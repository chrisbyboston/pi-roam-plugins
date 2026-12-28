// Deterministic server E2E tests for Sidequests on a real Pi Roam `testServer` with a stand-in provider:
// - Depth-3 lineage chain (`Root -> SQ1 -> SQ2 -> SQ3`) preserving exact root & parent IDs and EntryIds.
// - Private session sharing inheritance (`private` parent -> `private` sidequest).
// - Concurrent idempotency with `clientRequestId`.
// - Promote (rename + move to a real `Project` workspace) keeping read-only origin link intact.
// - Moving a parent session does NOT cascade archive/delete.
// - Archive cascade archives unpromoted descendants recursively and stops strictly at promoted nodes.
// - Delete cascade removes unpromoted descendants recursively and preserves promoted child origin link (`parentState: "deleted"`).
// - Interrupted summarizing recovery, promote-vs-archive race under lineage lock, failed-delete retry, restart recovery,
//   client disconnect survival, naming while summarizing, directory sync, and authorization.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
	BACKGROUND_CONTEXT,
	type Ctx,
	type PersonId,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
	sessionOf,
	type TypedPath,
	Workspace,
	type WorkspaceId,
	withCancel,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { ChatEntry, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { addTo, answered, ownerOf, piOf, plugins, readChat, wordsOf } from "../../../test-support/chats.ts";
import { standInProvider } from "../../../test-support/stand-in-provider.ts";
import { ForkWorker } from "../../fork-chat/contract.ts";
import {
	archiveUnpromotedDescendants,
	probeSessionStateForCaller,
	removeUnpromotedDescendants,
	withLineageLock,
} from "../cascade.ts";
import { HandoffService, SidequestView } from "../contract.ts";
import { SidequestStore } from "../store.ts";

const ctx = BACKGROUND_CONTEXT;
const OUTSIDER = "00000000-0000-4000-8000-000000000002" as PersonId;

let server: TestServer;
let provider: Awaited<ReturnType<typeof standInProvider>>;
let model: ModelChoice;
let owner: PersonId;
let pi: WorkspaceId;
let tempDir: string;
let projectA: WorkspaceId;
let projectB: WorkspaceId;
let summaryCounter = 0;

before(async () => {
	tempDir = mkdtempSync(join(tmpdir(), "pi-sidequest-e2e-"));
	provider = await standInProvider({
		models: [{ id: "mock-sidequest", reasoning: true, thinking: "low" }],
		answer: (req) => {
			if (req.raw.includes("structured context checkpoint summary")) {
				summaryCounter += 1;
				return `Title: Sidequest summary ${summaryCounter}\n\n## Goal\nContinue work.\n\n## Critical Context\nSummary #${summaryCounter}.`;
			}
			return "Stand-in sidequest answer.";
		},
	});
	server = await testServer({ plugins: plugins("answer-actions", "fork-chat", "handoff-chat") }, ctx);
	[model] = (await provider.addTo(server)) as [ModelChoice];
	owner = await ownerOf(server);
	pi = await piOf(server);

	// Create two real Project workspaces for move/promote tests.
	const made = await server.host.root(async (root) => {
		const things = await root.get(Things, {});
		try {
			const a = await makeWorkspace(
				things,
				Project,
				{
					workspace: pi,
					name: "Project A",
					input: { folder: tempDir as TypedPath },
					by: { kind: "person", person: owner },
				},
				root,
			);
			const b = await makeWorkspace(
				things,
				Project,
				{
					workspace: pi,
					name: "Project B",
					input: { folder: tempDir as TypedPath },
					by: { kind: "person", person: owner },
				},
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

afterEach(() => {
	provider.requests.length = 0;
	provider.asked.length = 0;
});

after(async () => {
	await server?.close(ctx);
	provider?.close();
	if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

async function makeSession(
	name: string,
	parent: WorkspaceId,
	shared: boolean,
	assistantAt: number,
	text: string,
): Promise<SessionId> {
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
			await addTo(server, session, [{ user: `Question in ${name}` }, { assistant: text, at: assistantAt }]);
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

async function waitForState(
	session: SessionId,
	expected: "live" | "archived" | "deleted",
	timeoutMs = 10_000,
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const now = await stateOf(session);
		if (now.state === expected) return;
		if (Date.now() >= deadline) {
			throw new Error(`Expected session ${session} to become ${expected}, stayed ${now.state}`);
		}
		await sleep(50);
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

	// Concurrent duplicate request with identical clientRequestId creates exactly one session and calls model once.
	const [r1, r2] = await Promise.all([
		handOffAs(owner, { session: rootSession, timestamp: rootAt, clientRequestId: "req-dup-1" }),
		handOffAs(owner, { session: rootSession, timestamp: rootAt, clientRequestId: "req-dup-1" }),
	]);
	assert.equal(r1.session, r2.session, "idempotent clientRequestId returns the same session");
	assert.equal(provider.requests.length, 1, "concurrent duplicate request summarizes once");
	assert.match(provider.requests[0]!.raw, /alpha-901/);
	assert.equal(r1.sidequest?.depth, 1);
	assert.equal(r1.sidequest?.rootSession, rootSession);
	assert.equal(r1.sidequest?.parentSession, rootSession);
	assert.equal(await isPrivate(r1.session), true, "sidequest inherits private setting from parent");

	// Retry after completion returns the same session without re-summarizing.
	const r3 = await handOffAs(owner, { session: rootSession, timestamp: rootAt, clientRequestId: "req-dup-1" });
	assert.equal(r3.session, r1.session);
	assert.equal(provider.requests.length, 1);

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
	const outsiderList = await outsiderClient.root(async (c) => (await c.get(SidequestView, {})).list({}, c), ctx);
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

	// Wait until the cascade watcher has registered rootSession as live, then move Root from Project A to Project B.
	for (const end = Date.now() + 10_000; Date.now() < end; await sleep(20)) {
		const watched = await withStore((store, root) => store.watchedStates({}, root));
		if (watched.some((row) => row.session === rootSession && row.state === "live")) break;
	}
	const beforeMoveVersion = (await directory()).version;
	await moveAsOwner(rootSession, projectA, projectB);
	await untilDirectory(
		"move processed by cascade watcher",
		({ version, rows }) =>
			version > beforeMoveVersion && rows.find((row) => row.session === sq1.session)?.beside === false,
	);
	await withLineageLock(async () => {});
	assert.equal((await stateOf(sq1.session)).state, "live", "moving parent must not cascade");
	assert.equal((await stateOf(sq2.session)).state, "live", "moving parent must not cascade");

	// Archiving Root cascades to unpromoted SQ1 and SQ2, while promoted SQ3 and its child SQ4 stay live.
	await archiveAsOwner(rootSession, projectB, true);
	await waitForState(sq1.session, "archived");
	await waitForState(sq2.session, "archived");
	// Wait for the cascade watcher to record rootSession as handled (`watchedStates === "archived"`), which only
	// commits after `archiveUnpromotedDescendants` finishes for every target.
	for (const end = Date.now() + 10_000; ; await sleep(20)) {
		const watched = await withStore((store, root) => store.watchedStates({}, root));
		if (watched.some((row) => row.session === rootSession && row.state === "archived")) break;
		assert.ok(Date.now() < end, "cascade watcher never marked rootSession archived");
	}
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

test("sidequest e2e: interrupted summarizing row is never returned as false success, and promotion wins race under lineage lock", async () => {
	const rootAt = 1_700_004_000_000;
	const raceRoot = await makeSession("Race Root", projectA, true, rootAt, "Race anchor zeta-808");
	const sq = await handOffAs(owner, { session: raceRoot, timestamp: rootAt, clientRequestId: "race-sq-1" });

	// Simulate an interrupted handoff: a session stuck in `summarizing` with NO committed work.
	const staleId = await server.host.root(async (root) => {
		const things = await root.get(Things, {});
		try {
			const made = await makeWorkspace(
				things,
				SessionWorkspace,
				{
					workspace: projectA,
					name: "Stale Partial",
					input: { shared: true, model, location: null, nameFromFirstMessage: false },
					by: { kind: "person", person: owner },
				},
				root,
			);
			return sessionOf(made.workspace);
		} finally {
			things.release();
		}
	}, ctx);
	await server.host.root(async (root) => {
		const store = await root.get(SidequestStore, {});
		try {
			await store.put(
				{
					session: staleId,
					name: "Stale Partial",
					parentWorkspace: projectA,
					parentSession: raceRoot,
					parentConversation: sq.sidequest!.parentConversation,
					parentEntryId: sq.sidequest!.parentEntryId,
					parentTimestamp: rootAt,
					parentSnippet: "",
					rootSession: raceRoot,
					rootConversation: sq.sidequest!.parentConversation,
					rootEntryId: sq.sidequest!.parentEntryId,
					depth: 1,
					promoted: false,
					promotedAt: null,
					status: "summarizing",
					createdAt: Date.now(),
					clientRequestId: "stale-req-1",
					createdBy: owner,
				},
				root,
			);
		} finally {
			store.release();
		}
	}, ctx);

	// Retrying `stale-req-1` must NOT return the stuck `staleId`; it cleans it up and creates a finished `ready` session.
	const recovered = await handOffAs(owner, { session: raceRoot, timestamp: rootAt, clientRequestId: "stale-req-1" });
	assert.notEqual(recovered.session, staleId, "interrupted summarizing row must not be returned as false success");
	assert.equal(recovered.sidequest?.status, "ready");
	assert.equal((await stateOf(staleId)).state, "deleted", "abandoned partial session is cleaned up");

	// Simulate a summary-only (pi.reset, ZERO assistant answers) handoff whose `onReady` write failed:
	// retry MUST preserve it and reconcile to `ready` instead of deleting it.
	const resetOnlyId = await server.host.root(async (root) => {
		const things = await root.get(Things, {});
		try {
			const made = await makeWorkspace(
				things,
				SessionWorkspace,
				{
					workspace: projectA,
					name: "Reset Only Committed",
					input: { shared: true, model, location: null, nameFromFirstMessage: false },
					by: { kind: "person", person: owner },
				},
				root,
			);
			const session = sessionOf(made.workspace);
			await addTo(server, session, [{ summary: "## Goal\nReset-only summary with no assistant reply yet." }]);
			return session;
		} finally {
			things.release();
		}
	}, ctx);
	await server.host.root(async (root) => {
		const store = await root.get(SidequestStore, {});
		try {
			await store.put(
				{
					session: resetOnlyId,
					name: "Reset Only Committed",
					parentWorkspace: projectA,
					parentSession: raceRoot,
					parentConversation: sq.sidequest!.parentConversation,
					parentEntryId: sq.sidequest!.parentEntryId,
					parentTimestamp: rootAt,
					parentSnippet: "",
					rootSession: raceRoot,
					rootConversation: sq.sidequest!.parentConversation,
					rootEntryId: sq.sidequest!.parentEntryId,
					depth: 1,
					promoted: false,
					promotedAt: null,
					status: "summarizing",
					createdAt: Date.now(),
					clientRequestId: "active-reset-only-1",
					createdBy: owner,
				},
				root,
			);
		} finally {
			store.release();
		}
	}, ctx);
	const healed = await handOffAs(owner, {
		session: raceRoot,
		timestamp: rootAt,
		clientRequestId: "active-reset-only-1",
	});
	assert.equal(healed.session, resetOnlyId, "reset-only handoff is preserved and reconciled to ready");
	assert.equal(healed.sidequest?.status, "ready");
	assert.equal((await stateOf(resetOnlyId)).state, "live");

	// Simulate an archived interrupted row: retry MUST preserve the archived session and retain its lineage record.
	const archivedInterruptedId = await makeSession(
		"Archived Interrupted",
		projectA,
		true,
		rootAt + 3000,
		"archived work",
	);
	await server.host.root(async (root) => {
		const pRef = await root.get(Workspace, { workspace: projectA });
		try {
			await withTicks(pRef, "move")!.archiveWorkspace({ workspace: archivedInterruptedId, archived: true }, root);
		} finally {
			pRef.release();
		}
	}, ctx);
	await server.host.root(async (root) => {
		const store = await root.get(SidequestStore, {});
		try {
			await store.put(
				{
					session: archivedInterruptedId,
					name: "Archived Interrupted",
					parentWorkspace: projectA,
					parentSession: raceRoot,
					parentConversation: sq.sidequest!.parentConversation,
					parentEntryId: sq.sidequest!.parentEntryId,
					parentTimestamp: rootAt,
					parentSnippet: "",
					rootSession: raceRoot,
					rootConversation: sq.sidequest!.parentConversation,
					rootEntryId: sq.sidequest!.parentEntryId,
					depth: 1,
					promoted: false,
					promotedAt: null,
					status: "summarizing",
					createdAt: Date.now(),
					clientRequestId: "archived-interrupted-1",
					createdBy: owner,
				},
				root,
			);
		} finally {
			store.release();
		}
	}, ctx);
	await assert.rejects(
		() => handOffAs(owner, { session: raceRoot, timestamp: rootAt, clientRequestId: "archived-interrupted-1" }),
		/archived or inaccessible/,
	);
	assert.equal(
		(await stateOf(archivedInterruptedId)).state,
		"archived",
		"archived interrupted session must NOT be deleted",
	);

	// Grant OUTSIDER editor access on projectA and raceRoot, then verify that a private archived sidequest
	// whose ArchivedPlace denies OUTSIDER is STILL preserved.
	await server.host.root(async (root) => {
		const projRef = await root.get(Workspace, { workspace: projectA });
		try {
			await withTicks(projRef, "share")!.setRole(
				{ party: { kind: "person", person: OUTSIDER }, role: "editor" },
				root,
			);
		} finally {
			projRef.release();
		}
	}, ctx);
	const creatorHiddenId = await makeSession("Hidden Archived", projectA, false, rootAt + 3500, "private archived");
	await server.host.root(async (root) => {
		const pRef = await root.get(Workspace, { workspace: projectA });
		try {
			await withTicks(pRef, "move")!.archiveWorkspace({ workspace: creatorHiddenId, archived: true }, root);
		} finally {
			pRef.release();
		}
	}, ctx);
	const outsiderState = await (await viewAs(OUTSIDER)).root(
		(c) => server.host.root((root) => probeSessionStateForCaller(root, c, creatorHiddenId), ctx),
		ctx,
	);
	assert.equal(outsiderState.state, "deleted", "ArchivedPlace denies outsider (looks indistinguishable from deleted)");
	await server.host.root(async (root) => {
		const store = await root.get(SidequestStore, {});
		try {
			await store.put(
				{
					session: creatorHiddenId,
					name: "Hidden Archived",
					parentWorkspace: projectA,
					parentSession: raceRoot,
					parentConversation: sq.sidequest!.parentConversation,
					parentEntryId: sq.sidequest!.parentEntryId,
					parentTimestamp: rootAt,
					parentSnippet: "",
					rootSession: raceRoot,
					rootConversation: sq.sidequest!.parentConversation,
					rootEntryId: sq.sidequest!.parentEntryId,
					depth: 1,
					promoted: false,
					promotedAt: null,
					status: "summarizing",
					createdAt: Date.now(),
					clientRequestId: "hidden-archived-1",
					createdBy: OUTSIDER,
				},
				root,
			);
			assert.equal(await store.isDeleted({ session: creatorHiddenId }, root), false);
		} finally {
			store.release();
		}
	}, ctx);
	await assert.rejects(
		() => handOffAs(OUTSIDER, { session: raceRoot, timestamp: rootAt, clientRequestId: "hidden-archived-1" }),
		/archived or inaccessible/,
	);
	await server.host.root(async (root) => {
		const store = await root.get(SidequestStore, {});
		try {
			assert.notEqual(await store.get({ session: creatorHiddenId }, root), null, "private archived row retained");
			await store.remove({ session: creatorHiddenId }, root);
			assert.notEqual(await store.get({ session: archivedInterruptedId }, root), null, "lineage record retained");
			await store.remove({ session: archivedInterruptedId }, root);
		} finally {
			store.release();
		}
	}, ctx);

	// Seed an authoritative deletion marker directly on a nonexistent session ID; prove recovery itself clears the row.
	const alreadyGoneId = "00000000-0000-4000-8000-00000000d31e" as SessionId;
	await server.host.root(async (root) => {
		const store = await root.get(SidequestStore, {});
		try {
			await store.recordDeleted({ session: alreadyGoneId }, root);
			await store.put(
				{
					session: alreadyGoneId,
					name: "Already Gone",
					parentWorkspace: projectA,
					parentSession: raceRoot,
					parentConversation: sq.sidequest!.parentConversation,
					parentEntryId: sq.sidequest!.parentEntryId,
					parentTimestamp: rootAt,
					parentSnippet: "",
					rootSession: raceRoot,
					rootConversation: sq.sidequest!.parentConversation,
					rootEntryId: sq.sidequest!.parentEntryId,
					depth: 1,
					promoted: false,
					promotedAt: null,
					status: "summarizing",
					createdAt: Date.now(),
					clientRequestId: "already-gone-1",
					createdBy: owner,
				},
				root,
			);
			assert.notEqual(await store.get({ session: alreadyGoneId }, root), null, "stale row present before retry");
		} finally {
			store.release();
		}
	}, ctx);
	const recoveredFromGone = await handOffAs(owner, {
		session: raceRoot,
		timestamp: rootAt,
		clientRequestId: "already-gone-1",
	});
	assert.notEqual(recoveredFromGone.session, alreadyGoneId);
	assert.equal(recoveredFromGone.sidequest?.status, "ready");
	await server.host.root(async (root) => {
		const store = await root.get(SidequestStore, {});
		try {
			assert.equal(await store.get({ session: alreadyGoneId }, root), null, "stale deleted row cleared on retry");
		} finally {
			store.release();
		}
	}, ctx);

	// Promote-vs-archive interleaving through the real server under the lineage lock.
	const ownerClient = await viewAs(owner);
	const [promoteRes] = await Promise.allSettled([
		ownerClient.root(
			async (c) => (await c.get(SidequestView, {})).promote({ session: sq.session, name: "Race Winner" }, c),
			ctx,
		),
		server.host.root(async (root) => {
			const store = await root.get(SidequestStore, {});
			try {
				await archiveUnpromotedDescendants(root, store, raceRoot);
			} finally {
				store.release();
			}
		}, ctx),
	]);
	const afterRaceState = (await stateOf(sq.session)).state;
	const afterRacePromoted = await server.host.root(async (root) => {
		const store = await root.get(SidequestStore, {});
		try {
			return (await store.get({ session: sq.session }, root))?.promoted ?? false;
		} finally {
			store.release();
		}
	}, ctx);
	if (promoteRes.status === "fulfilled") {
		assert.equal(afterRacePromoted, true);
		assert.equal(afterRaceState, "live", "promoted sidequest is never archived by concurrent cascade");
	} else {
		assert.equal(afterRacePromoted, false, "archived sidequest must not end up marked promoted");
		assert.equal(afterRaceState, "archived");
	}

	// Verify explicit promote-before-cascade ordering keeps the promoted session live.
	const explicitSq = await handOffAs(owner, { session: raceRoot, timestamp: rootAt, clientRequestId: "race-sq-2" });
	await ownerClient.root(
		async (c) =>
			(await c.get(SidequestView, {})).promote({ session: explicitSq.session, name: "Explicit Winner" }, c),
		ctx,
	);
	await server.host.root(async (root) => {
		const store = await root.get(SidequestStore, {});
		try {
			await archiveUnpromotedDescendants(root, store, raceRoot);
		} finally {
			store.release();
		}
	}, ctx);
	assert.equal((await stateOf(explicitSq.session)).state, "live");

	// A delete that can't be done keeps its row, for the retry: the sidequest was archived with the project it was moved to.
	const failSq = await handOffAs(owner, { session: raceRoot, timestamp: rootAt, clientRequestId: "race-sq-3" });
	const shelf = await server.host.root(async (root) => {
		const things = await root.get(Things, {});
		const by = { kind: "person", person: owner } as const;
		return (
			await makeWorkspace(
				things,
				Project,
				{ workspace: pi, name: "Shelf", input: { folder: tempDir as TypedPath }, by },
				root,
			)
		).workspace;
	}, ctx);
	await moveAsOwner(failSq.session as unknown as WorkspaceId, projectA, shelf);
	await archiveAsOwner(shelf, pi, true);
	await withStore(async (store, root) => {
		await assert.rejects(() => removeUnpromotedDescendants(root, store, raceRoot), /deletion\(s\) failed/);
		assert.notEqual(
			await store.get({ session: failSq.session }, root),
			null,
			"failed deletion must retain lineage row for retry",
		);
	});
	await archiveAsOwner(shelf, pi, false);
	await withStore(async (store, root) => {
		await removeUnpromotedDescendants(root, store, raceRoot);
		assert.equal(await store.get({ session: failSq.session }, root), null);
	});
	assert.equal((await stateOf(failSq.session)).state, "deleted");

	await withLineageLock(async () => {});
	assert.deepEqual(server.errors, []);
});

/** Runs `fn` on the lineage store, as server code. */
async function withStore<T>(
	fn: (store: Reference<typeof SidequestStore>, root: Ctx<PiRoamPrincipal>) => Promise<T>,
): Promise<T> {
	return server.host.root(async (root) => {
		const store = await root.get(SidequestStore, {});
		try {
			return await fn(store, root);
		} finally {
			store.release();
		}
	}, ctx);
}

/** A sidequest of `made`'s parent whose handoff a restart cut off, found again by `request`; with `steps` in its chat. */
async function cutOff(made: SessionId, request: string, steps: Parameters<typeof addTo>[2] = []): Promise<SessionId> {
	const by = { kind: "person", person: owner } as const;
	const input = { shared: true, model, location: null, nameFromFirstMessage: false };
	const cut = await server.host.root(async (root) => {
		const things = await root.get(Things, {});
		return sessionOf(
			(await makeWorkspace(things, SessionWorkspace, { workspace: projectA, name: request, input, by }, root))
				.workspace,
		);
	}, ctx);
	if (steps.length > 0) await addTo(server, cut, steps);
	await withStore(async (store, root) => {
		const row = (await store.get({ session: made }, root))!;
		await store.put({ ...row, session: cut, name: request, status: "summarizing", clientRequestId: request }, root);
	});
	return cut;
}

/** The directory's version and rows, as the owner sees them. */
async function directory() {
	return (await viewAs(owner)).root(async (c) => {
		const view = await c.get(SidequestView, {});
		return { version: view.version.value, rows: await view.list({}, c) };
	}, ctx);
}

/** Waits until `done` holds of the directory. */
async function untilDirectory(what: string, done: (now: Awaited<ReturnType<typeof directory>>) => boolean) {
	for (const end = Date.now() + 10_000; Date.now() < end; await sleep(50)) {
		const now = await directory();
		if (done(now)) return now;
	}
	throw new Error(`the directory never showed: ${what}`);
}

test("sidequest e2e: a retry after a restart between the summary and the first message sends that message, once", async () => {
	const at = 1_700_005_000_000;
	const source = await makeSession("Cut Off", projectA, true, at, "The harbour code is quay-7.");
	const args = {
		session: source,
		timestamp: at,
		clientRequestId: "cut-off",
		instructions: "Reply with only the harbour code.",
		start: true,
	};
	const made = await handOffAs(owner, args);
	await answered(server, made.session);
	provider.requests.length = 0;

	// As the restart leaves it: the summary is in, the row still says summarizing, and nothing was sent.
	const cut = await cutOff(made.session, "cut-off-half", [
		{ summary: "## Critical Context\nThe harbour code is quay-7." },
	]);

	const shown = (await directory()).rows.find((row) => row.session === cut);
	assert.equal(shown?.status, "ready", "a handoff nothing runs any more never shows as summarizing");
	const retry = { ...args, clientRequestId: "cut-off-half" };
	const healed = await handOffAs(owner, retry);
	assert.equal(healed.session, cut);
	assert.equal((await handOffAs(owner, retry)).session, cut);
	await answered(server, cut);
	assert.equal(provider.requests.length, 1, "first message sent to model exactly once across retries");
	assert.match(provider.requests[0]!.raw, /quay-7/);
	const sent = wordsOf(await readChat(server, cut)).filter((words) =>
		words.includes("Reply with only the harbour code."),
	);
	assert.equal(sent.length, 1, "sent once, however often it is asked for");
});

test("sidequest e2e: what a person made theirs meanwhile, promoted or written in, stays theirs; the retry makes another, and sends", async () => {
	const at = 1_700_005_020_000;
	const source = await makeSession("Theirs", projectA, true, at, "The hull is steel.");
	const made = await handOffAs(owner, { session: source, timestamp: at, clientRequestId: "theirs" });
	const args = { session: source, timestamp: at, instructions: "Reply with one word: hull.", start: true };

	const promoted = await cutOff(made.session, "theirs-promoted");
	await (await viewAs(owner)).root(
		async (c) => (await c.get(SidequestView, {})).promote({ session: promoted }, c),
		ctx,
	);
	const anew = await handOffAs(owner, { ...args, clientRequestId: "theirs-promoted" });
	assert.notEqual(anew.session, promoted);
	assert.equal((await stateOf(promoted)).state, "live");
	await answered(server, anew.session);
	const sent = wordsOf(await readChat(server, anew.session)).filter((words) =>
		words.includes("Reply with one word: hull."),
	);
	assert.equal(sent.length, 1, "the message went with the new one");
	assert.equal(
		(await handOffAs(owner, { ...args, clientRequestId: "theirs-promoted" })).session,
		anew.session,
		"and once",
	);

	// A message to the people in the session is no input of the agent's: an entry of a kind of its own.
	const chatted = await cutOff(made.session, "theirs-chatted");
	await server.host.root(async (root) => {
		const data = { text: "Mind the hull", author: { kind: "person", person: owner, name: "Owner" }, mentions: [] };
		const entry = { oldId: 1, kind: ChatEntry.kind, model: null, data } as never;
		await (await root.get(ForkWorker, { session: chatted })).seedPage({ entries: [entry], idMap: [] }, root);
	}, ctx);
	assert.notEqual((await handOffAs(owner, { ...args, clientRequestId: "theirs-chatted" })).session, chatted);
	assert.equal((await stateOf(chatted)).state, "live");

	// Nobody touched this one: it goes, and a whole one takes its place.
	const empty = await cutOff(made.session, "theirs-empty");
	assert.notEqual((await handOffAs(owner, { ...args, clientRequestId: "theirs-empty" })).session, empty);
	assert.equal((await stateOf(empty)).state, "deleted");
});

test("sidequest e2e: a page that lets go of its call leaves the sidequest going", async () => {
	const at = 1_700_005_050_000;
	const source = await makeSession("Let Go", projectA, true, at, "The anchor is iron.");
	const { context, cancel } = withCancel(ctx);
	const client = await viewAs(owner);
	const hold = provider.hold((req) => req.raw.includes("structured context checkpoint summary"));
	try {
		const call = client.root(
			async (c) =>
				(await c.get(HandoffService, {})).handoff(
					{
						session: source,
						timestamp: at,
						clientRequestId: "let-go",
						instructions: "Reply with only the anchor's metal.",
						start: true,
					},
					c,
				),
			context,
		);
		await hold.entered;
		const now = await untilDirectory("a sidequest summarizing", ({ rows }) =>
			rows.some((row) => row.parentSession === source),
		);
		cancel();
		await assert.rejects(call);
		const made = now.rows.find((row) => row.parentSession === source)!;
		assert.equal(made.status, "summarizing", "let go while it was being made");
		hold.release();
		await answered(server, made.session);
		await untilDirectory("it ready", ({ rows }) =>
			rows.some((row) => row.session === made.session && row.status === "ready"),
		);
		assert.ok(
			provider.requests.some((req) => req.raw.includes("Reply with only the anchor's metal.")),
			"first message was still sent after caller disconnected",
		);
	} finally {
		hold.release();
	}
});

test("sidequest e2e: it is called by what was asked until its summary names it, and can't be promoted before", async () => {
	const at = 1_700_005_100_000;
	const source = await makeSession("Naming", projectA, true, at, "The mast is spruce.");
	const hold = provider.hold((req) => req.raw.includes("structured context checkpoint summary"));
	try {
		const running = handOffAs(owner, {
			session: source,
			timestamp: at,
			clientRequestId: "naming",
			instructions: "Which wood is the mast?\nOne word.",
			start: true,
		});
		await hold.entered;
		const now = await untilDirectory("a sidequest summarizing", ({ rows }) =>
			rows.some((row) => row.parentSession === source),
		);
		const row = now.rows.find((each) => each.parentSession === source)!;
		assert.equal(row.status, "summarizing");
		assert.equal(row.name, "Which wood is the mast?");
		await assert.rejects(
			(await viewAs(owner)).root(
				async (c) => (await c.get(SidequestView, {})).promote({ session: row.session }, c),
				ctx,
			),
			/still being prepared/,
		);
		hold.release();
		assert.equal((await running).sidequest?.status, "ready");
	} finally {
		hold.release();
	}
});

test("sidequest e2e: archived, renamed and moved in the sidebar, the directory follows, and a moved one still goes with its chat", async () => {
	const at = 1_700_005_200_000;
	const source = await makeSession("Followed", projectA, true, at, "The keel is oak.");
	const kept = await handOffAs(owner, { session: source, timestamp: at, clientRequestId: "followed-1" });
	const moved = await handOffAs(owner, { session: source, timestamp: at, clientRequestId: "followed-2" });
	const rowOf = (now: Awaited<ReturnType<typeof directory>>, session: SessionId) =>
		now.rows.find((row) => row.session === session);
	const start = await untilDirectory(
		"both",
		(now) => rowOf(now, kept.session) !== undefined && rowOf(now, moved.session) !== undefined,
	);
	assert.equal(rowOf(start, moved.session)!.beside, true);

	await server.host.root(async (root) => {
		const ref = await root.get(Workspace, { workspace: kept.session as unknown as WorkspaceId });
		await withTicks(ref, "rename")!.setName({ name: "Renamed by hand" }, root);
	}, ctx);
	const renamed = await untilDirectory("a new version for the rename", ({ version }) => version > start.version);
	assert.equal(rowOf(renamed, kept.session)!.name, "Renamed by hand");

	await moveAsOwner(moved.session as unknown as WorkspaceId, projectA, projectB);
	const after = await untilDirectory("the move", (now) => rowOf(now, moved.session)?.parentWorkspace === projectB);
	assert.equal(rowOf(after, moved.session)!.beside, false, "listed where it was moved to");

	await archiveAsOwner(kept.session as unknown as WorkspaceId, projectA, true);
	const archived = await untilDirectory("a new version for the archive", ({ version }) => version > after.version);
	assert.equal(rowOf(archived, kept.session), undefined);

	// Archived where it was moved to, it is deleted with the chat it came from.
	await archiveAsOwner(moved.session as unknown as WorkspaceId, projectB, true);
	// Also where nobody saw it move before it was archived: its row still names the old place.
	await withStore((store, root) =>
		store.syncPlace({ session: moved.session, parentWorkspace: projectA, name: moved.name }, root),
	);
	await removeAsOwner(source as unknown as WorkspaceId, projectA);
	await waitForState(moved.session, "deleted");
	await waitForState(kept.session, "deleted");
	assert.deepEqual(server.errors, []);
});

test("sidequest e2e: promoting into another workspace asks what Pi Roam asks of a move: Share on the session too", async () => {
	const at = 1_700_005_300_000;
	const editor = "00000000-0000-4000-8000-000000000003" as PersonId;
	const source = await makeSession("Asks", projectA, true, at, "The sail is canvas.");
	const made = await handOffAs(owner, { session: source, timestamp: at, clientRequestId: "asks" });
	await server.host.root(async (root) => {
		for (const workspace of [projectA, projectB]) {
			const ref = await root.get(Workspace, { workspace });
			await withTicks(ref, "share")!.setRole({ party: { kind: "person", person: editor }, role: "editor" }, root);
		}
	}, ctx);
	const promoteAs = async (person: PersonId) =>
		(await viewAs(person)).root(
			async (c) => (await c.get(SidequestView, {})).promote({ session: made.session, workspace: projectB }, c),
			ctx,
		);
	await assert.rejects(promoteAs(editor));
	assert.equal(await parentOf(made.session), projectA, "an Editor may not take it elsewhere");
	assert.equal((await directory()).rows.find((row) => row.session === made.session)?.promoted, false);
	assert.equal((await promoteAs(owner)).workspace, projectB);
});
