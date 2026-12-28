// Hermetic server E2E tests for Sidequests on a real Pi Roam `testServer` + real model:
// - Depth-3 lineage chain (`Root -> SQ1 -> SQ2 -> SQ3`) preserving exact root & parent IDs and EntryIds.
// - Private session sharing inheritance (`private` parent -> `private` sidequest).
// - Concurrent idempotency with `clientRequestId`.
// - Promote (rename + move to a real `Project` workspace) keeping read-only origin link intact.
// - Moving a parent session does NOT cascade archive/delete.
// - Archive cascade archives unpromoted descendants recursively and stops strictly at promoted nodes.
// - Delete cascade removes unpromoted descendants recursively and preserves promoted child origin link (`parentState: "deleted"`).
// - Authorization & privacy: a second person without access sees nothing in `list`, and is refused `lineage`/`promote`.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
	BACKGROUND_CONTEXT,
	type PersonId,
	type SessionId,
	sessionOf,
	type TypedPath,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { addTo, ownerOf, piOf, plugins } from "../../../test-support/chats.ts";
import { MODEL, realModels } from "../../../test-support/real-models.ts";
import { HandoffService, SidequestView } from "../contract.ts";
import { probeSessionStateForCaller } from "../cascade.ts";

const ctx = BACKGROUND_CONTEXT;
const OUTSIDER = "00000000-0000-4000-8000-000000000002" as PersonId;

let server: TestServer;
let model: Awaited<ReturnType<typeof realModels>>[number];
let owner: PersonId;
let pi: WorkspaceId;
let tempDir: string;
let projectA: WorkspaceId;
let projectB: WorkspaceId;

before(async () => {
	tempDir = mkdtempSync(join(tmpdir(), "pi-sidequest-e2e-"));
	server = await testServer({ plugins: plugins("answer-actions", "fork-chat", "handoff-chat") }, ctx);
	[model] = (await realModels(server, [MODEL], ctx)) as [typeof model];
	owner = await ownerOf(server);
	pi = await piOf(server);

	// Create two real Project workspaces for move/promote tests.
	const made = await server.host.root(async (root) => {
		const things = await root.get(Things, {});
		try {
			const a = await makeWorkspace(
				things,
				Project,
				{ workspace: pi, name: "Project A", input: { folder: tempDir as TypedPath }, by: { kind: "person", person: owner } },
				root,
			);
			const b = await makeWorkspace(
				things,
				Project,
				{ workspace: pi, name: "Project B", input: { folder: tempDir as TypedPath }, by: { kind: "person", person: owner } },
				root,
			);
			return { a: a.workspace, b: b.workspace };
		} finally {
			things.release();
		}
	}, ctx);
	projectA = made.a;
	projectB = made.b;
});

after(async () => {
	await server?.close(ctx);
	if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

async function makeSession(name: string, parent: WorkspaceId, shared: boolean, assistantAt: number, text: string): Promise<SessionId> {
	return server.host.root(async (root) => {
		const things = await root.get(Things, {});
		try {
			const made = await makeWorkspace(
				things,
				SessionWorkspace,
				{
					workspace: parent,
					name,
					input: { shared, model, location: null, nameFromFirstMessage: false },
					by: { kind: "person", person: owner },
				},
				root,
			);
			const session = sessionOf(made.workspace);
			await addTo(server, session, [
				{ user: `Question in ${name}` },
				{ assistant: text, at: assistantAt },
			]);
			return session;
		} finally {
			things.release();
		}
	}, ctx);
}

async function isPrivate(session: SessionId): Promise<boolean> {
	return server.host.root(async (root) => {
		const ref = await root.get(Workspace, { workspace: session });
		try {
			return ref.info.value.present ? ref.info.value.private : false;
		} finally {
			ref.release();
		}
	}, ctx);
}

async function parentOf(session: SessionId): Promise<WorkspaceId | null> {
	return server.host.root(async (root) => {
		const ref = await root.get(Workspace, { workspace: session });
		try {
			return ref.info.value.present ? ref.info.value.parent : null;
		} finally {
			ref.release();
		}
	}, ctx);
}

async function stateOf(session: SessionId) {
	const ownerClient = await viewAs(owner);
	return ownerClient.root(
		(callerCtx) => server.host.root((root) => probeSessionStateForCaller(root, callerCtx, session), ctx),
		ctx,
	);
}

async function waitForState(session: SessionId, expected: "live" | "archived" | "deleted", timeoutMs = 10_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const now = await stateOf(session);
		if (now.state === expected) return;
		if (Date.now() >= deadline) {
			throw new Error(`Expected session ${session} to become ${expected}, stayed ${now.state}`);
		}
		await sleep(100);
	}
}

async function handOffAs(person: PersonId, args: Record<string, unknown>) {
	const client = await server.client({ kind: "person", person, name: person === owner ? "Owner" : "Outsider" }, ctx);
	return client.root(async (c) => (await c.get(HandoffService, {})).handoff(args as never, c), ctx);
}

async function viewAs(person: PersonId) {
	return server.client({ kind: "person", person, name: person === owner ? "Owner" : "Outsider" }, ctx);
}

async function archiveAsOwner(workspace: WorkspaceId, parent: WorkspaceId, archived: boolean) {
	await server.host.root(async (root) => {
		const ref = await root.get(Workspace, { workspace: parent });
		try {
			await withTicks(ref, "move")!.archiveWorkspace({ workspace, archived }, root);
		} finally {
			ref.release();
		}
	}, ctx);
}

async function removeAsOwner(workspace: WorkspaceId, parent: WorkspaceId) {
	await server.host.root(async (root) => {
		const ref = await root.get(Workspace, { workspace: parent });
		try {
			await withTicks(ref, "move")!.removeWorkspace({ workspace }, root);
		} finally {
			ref.release();
		}
	}, ctx);
}

async function moveAsOwner(workspace: WorkspaceId, from: WorkspaceId, to: WorkspaceId) {
	await server.host.root(async (root) => {
		const ref = await root.get(Workspace, { workspace: from });
		try {
			await withTicks(ref, "move")!.moveWorkspace({ workspace, to }, root);
		} finally {
			ref.release();
		}
	}, ctx);
}

test("sidequest e2e: depth-3 chain, private sharing inheritance, idempotent request, and privacy isolation", async () => {
	const rootAt = 1_700_001_000_000;
	const sq1At = 1_700_001_010_000;
	const sq2At = 1_700_001_020_000;

	const rootSession = await makeSession("Private Root", pi, false, rootAt, "Root secret anchor alpha-901");
	assert.equal(await isPrivate(rootSession), true);

	// Concurrent duplicate request with identical clientRequestId creates exactly one session.
	const [r1, r2] = await Promise.all([
		handOffAs(owner, { session: rootSession, timestamp: rootAt, clientRequestId: "req-dup-1" }),
		handOffAs(owner, { session: rootSession, timestamp: rootAt, clientRequestId: "req-dup-1" }),
	]);
	assert.equal(r1.session, r2.session, "idempotent clientRequestId returns the same session");
	assert.equal(r1.sidequest?.depth, 1);
	assert.equal(r1.sidequest?.rootSession, rootSession);
	assert.equal(r1.sidequest?.parentSession, rootSession);
	assert.equal(await isPrivate(r1.session), true, "sidequest inherits private setting from parent");

	// Retry after completion returns the same session as well.
	const r3 = await handOffAs(owner, { session: rootSession, timestamp: rootAt, clientRequestId: "req-dup-1" });
	assert.equal(r3.session, r1.session);

	// Seed SQ1 so SQ2 can branch from a known timestamp, then SQ3 from SQ2.
	await addTo(server, r1.session, [{ user: "Step 1" }, { assistant: "SQ1 fact beta-902", at: sq1At }]);
	const sq2 = await handOffAs(owner, { session: r1.session, timestamp: sq1At, clientRequestId: "req-sq2" });
	assert.equal(sq2.sidequest?.depth, 2);
	assert.equal(sq2.sidequest?.parentSession, r1.session);
	assert.equal(sq2.sidequest?.rootSession, rootSession);
	assert.equal(sq2.sidequest?.rootEntryId, r1.sidequest?.parentEntryId);

	await addTo(server, sq2.session, [{ user: "Step 2" }, { assistant: "SQ2 fact gamma-903", at: sq2At }]);
	const sq3 = await handOffAs(owner, { session: sq2.session, timestamp: sq2At, clientRequestId: "req-sq3" });
	assert.equal(sq3.sidequest?.depth, 3);
	assert.equal(sq3.sidequest?.parentSession, sq2.session);
	assert.equal(sq3.sidequest?.rootSession, rootSession);

	// Verify lineage chain returned by SidequestView.
	const ownerClient = await viewAs(owner);
	const lineage = await ownerClient.root(
		async (c) => (await c.get(SidequestView, {})).lineage({ session: sq3.session }, c),
		ctx,
	);
	assert.equal(lineage.isSidequest, true);
	assert.deepEqual(
		lineage.chain.map((node) => node.session),
		[rootSession, r1.session, sq2.session, sq3.session],
	);
	assert.ok(lineage.chain[0]!.entryId !== undefined && lineage.chain[0]!.conversation !== undefined);

	// Outsider without read permission sees none of the private sidequests and cannot inspect/promote them.
	const outsiderClient = await viewAs(OUTSIDER);
	const outsiderList = await outsiderClient.root(
		async (c) => (await c.get(SidequestView, {})).list({}, c),
		ctx,
	);
	assert.equal(
		outsiderList.some((row) => [r1.session, sq2.session, sq3.session].includes(row.session)),
		false,
		"outsider cannot see private sidequests",
	);
	await assert.rejects(() =>
		outsiderClient.root(async (c) => (await c.get(SidequestView, {})).lineage({ session: sq3.session }, c), ctx),
	);
	await assert.rejects(() =>
		outsiderClient.root(async (c) => (await c.get(SidequestView, {})).promote({ session: sq3.session }, c), ctx),
	);
});

test("sidequest e2e: promote moves/renames with read-only origin, move parent does not cascade, archive cascade shields promoted subtree", async () => {
	const rootAt = 1_700_002_000_000;
	const sq1At = 1_700_002_010_000;
	const sq3At = 1_700_002_020_000;

	const rootSession = await makeSession("Cascade Root", projectA, true, rootAt, "Root context delta-100");
	const sq1 = await handOffAs(owner, { session: rootSession, timestamp: rootAt, clientRequestId: "arc-sq1" });
	await addTo(server, sq1.session, [{ user: "go" }, { assistant: "SQ1 output", at: sq1At }]);
	const sq2 = await handOffAs(owner, { session: sq1.session, timestamp: sq1At, clientRequestId: "arc-sq2" });

	const sq3 = await handOffAs(owner, { session: rootSession, timestamp: rootAt, clientRequestId: "arc-sq3" });
	await addTo(server, sq3.session, [{ user: "go" }, { assistant: "SQ3 output", at: sq3At }]);
	const sq4 = await handOffAs(owner, { session: sq3.session, timestamp: sq3At, clientRequestId: "arc-sq4" });

	// Promote SQ3 -> rename + move into Project B.
	const ownerClient = await viewAs(owner);
	const promoted = await ownerClient.root(
		async (c) =>
			(await c.get(SidequestView, {})).promote(
				{ session: sq3.session, workspace: projectB, name: "Standalone Investigation" },
				c,
			),
		ctx,
	);
	assert.equal(promoted.name, "Standalone Investigation");
	assert.equal(promoted.workspace, projectB);
	assert.equal(promoted.sidequest.promoted, true);
	assert.equal(promoted.sidequest.parentSession, rootSession, "origin link preserved read-only");
	assert.equal(await parentOf(sq3.session), projectB);

	// Moving Root from Project A to Project B must NOT archive or delete SQ1 or SQ2.
	await moveAsOwner(rootSession, projectA, projectB);
	await sleep(300);
	assert.equal((await stateOf(sq1.session)).state, "live", "moving parent must not cascade");
	assert.equal((await stateOf(sq2.session)).state, "live", "moving parent must not cascade");

	// Archiving Root cascades to unpromoted SQ1 and SQ2, while promoted SQ3 and its child SQ4 stay live!
	await archiveAsOwner(rootSession, projectB, true);
	await waitForState(sq1.session, "archived");
	await waitForState(sq2.session, "archived");
	await sleep(300);
	assert.equal((await stateOf(sq3.session)).state, "live", "promoted SQ3 survives parent archive");
	assert.equal((await stateOf(sq4.session)).state, "live", "child SQ4 under promoted SQ3 survives parent archive");

	// SQ3's read-only origin link still reports archived parent cleanly.
	const sq3Lineage = await ownerClient.root(
		async (c) => (await c.get(SidequestView, {})).lineage({ session: sq3.session }, c),
		ctx,
	);
	assert.equal(sq3Lineage.self?.parentState, "archived");
	assert.equal(sq3Lineage.self?.parentSession, rootSession);
});

test("sidequest e2e: deleting parent cascades to unpromoted descendants and keeps promoted child with deleted origin state", async () => {
	const rootAt = 1_700_003_000_000;
	const dq1At = 1_700_003_010_000;

	const delRoot = await makeSession("Delete Root", projectA, true, rootAt, "Delete root context omega-500");
	const dq1 = await handOffAs(owner, { session: delRoot, timestamp: rootAt, clientRequestId: "del-dq1" });
	await addTo(server, dq1.session, [{ user: "go" }, { assistant: "DQ1 output", at: dq1At }]);
	const dq2 = await handOffAs(owner, { session: dq1.session, timestamp: dq1At, clientRequestId: "del-dq2" });
	const dq3 = await handOffAs(owner, { session: dq1.session, timestamp: dq1At, clientRequestId: "del-dq3" });

	// Promote DQ3 so it survives even though its immediate parent DQ1 is unpromoted and gets deleted with DelRoot.
	const ownerClient = await viewAs(owner);
	await ownerClient.root(
		async (c) => (await c.get(SidequestView, {})).promote({ session: dq3.session, name: "Survivor" }, c),
		ctx,
	);

	await removeAsOwner(delRoot, projectA);
	await waitForState(dq1.session, "deleted");
	await waitForState(dq2.session, "deleted");
	assert.equal((await stateOf(dq3.session)).state, "live", "promoted DQ3 survives ancestor deletion");

	const survivorLineage = await ownerClient.root(
		async (c) => (await c.get(SidequestView, {})).lineage({ session: dq3.session }, c),
		ctx,
	);
	assert.equal(survivorLineage.self?.promoted, true);
	assert.equal(survivorLineage.self?.parentState, "deleted");
	assert.equal(survivorLineage.self?.parentSession, dq1.session);

	assert.deepEqual(server.errors, []);
});
