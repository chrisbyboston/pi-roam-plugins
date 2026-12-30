// The whole way in a real Pi: backups turned on in pi.json go to the bucket by themselves, a session deleted in Pi stays
// there, one archived before backups were on gets there too and goes on once it is back, and `pull.ts` brings any of
// them back with every entry it had.

import assert from "node:assert/strict";
import { mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { type TestServer, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { addTo, chatNames, makeChat, piOf, plugins } from "../../../test-support/chats.ts";
import { pullTo } from "../pull.ts";
import { type FakeS3, fakeS3 } from "./fake-s3.ts";

async function until(what: string, done: () => boolean | Promise<boolean>): Promise<void> {
	for (const end = Date.now() + 30_000; Date.now() < end; await sleep(100)) if (await done()) return;
	throw new Error(`timed out: ${what}`);
}

/** The words of a store's entries. */
function saidIn(path: string): string {
	const store = new DatabaseSync(path, { readOnly: true });
	try {
		return JSON.stringify(store.prepare('SELECT record FROM "pi.harness.durable:entries" ORDER BY id').all());
	} finally {
		store.close();
	}
}

/** Turns backups to `s3` on (or only names it as the place) as `pi.json` does. */
async function backUpTo(s3: FakeS3, dataDir: string, enabled = true): Promise<void> {
	const value = { enabled, target: { type: "s3", settings: s3.settings } };
	const config = JSON.stringify({ kinds: { "pi.backup.backup": { value } } });
	await writeFile(join(dataDir, "pi.json"), config, { mode: 0o600 });
}

/** Runs `check` with a Pi, its data folder, a bucket, and a folder of the test's own. */
async function withPi(
	check: (server: TestServer, dataDir: string, s3: FakeS3, folder: string) => Promise<void>,
): Promise<void> {
	const s3 = await fakeS3();
	const folder = await mkdtemp(join(tmpdir(), "s3-backup-e2e-"));
	const server = await testServer({ plugins: plugins("answer-actions", "fork-chat", "s3-backup") }, context);
	try {
		await check(server, (await server.host.registry(ServerRuntime, context)).value.dataDir, s3, folder);
		assert.deepEqual(s3.others, [], "nothing but reads and writes at the bucket");
	} finally {
		await server.close(context);
		await s3.close();
		await rm(folder, { recursive: true, force: true });
	}
}

const headOf = (s3: FakeS3, session: string) =>
	s3.objects.get(`${s3.settings.prefix}/${session}/head.json`)?.toString();

test("e2e: a session is backed up by itself, outlives its deletion, and comes back whole", () =>
	withPi(async (server, dataDir, s3, folder) => {
		const session = await makeChat(server, "Referenced by an eval", null as never, [
			{ user: "never write to customers_live" },
			{ assistant: "understood" },
		]);
		await backUpTo(s3, dataDir);
		await until("the session at the bucket", () => headOf(s3, session) !== undefined);
		await until("the server's own store too", () =>
			[...s3.objects.keys()].some((name) => /\/server-[^/]+\/head\.json$/.test(name)),
		);

		await (await thingsStore(server.host, context)).removeWorkspace({ workspace: session as never }, context);
		await until("the session gone from Pi", async () => !(await chatNames(server)).includes("Referenced by an eval"));
		// Pi asks the target to delete the backup after the removal: long enough for that to have happened.
		await sleep(1_500);
		assert.notEqual(headOf(s3, session), undefined);

		const pulled = join(folder, "store.sqlite");
		assert((await pullTo(s3.settings, session, pulled)) > 0);
		assert.match(saidIn(pulled), /never write to customers_live.*understood/);
		await assert.rejects(pullTo(s3.settings, session, pulled), /EEXIST/);
		const body = [...s3.objects.keys()].find((name) => name.includes(`${session}/batches/`))!;
		s3.objects.set(body, Buffer.from("damaged"));
		await assert.rejects(pullTo(s3.settings, session, join(folder, "partial")));
		await assert.rejects(stat(join(folder, "partial")), /ENOENT/);
		await assert.rejects(pullTo(s3.settings, "no-such-session", join(folder, "none")), /no backup of session/);
	}));

test("e2e: a session archived before backups were on is backed up, and goes on from there once it is back", () =>
	withPi(async (server, dataDir, s3, folder) => {
		const session = await makeChat(server, "Archived", null as never, [{ user: "said before the archive" }]);
		const things = await thingsStore(server.host, context);
		const parent = await piOf(server);
		const archive = (archived: boolean) =>
			things.setArchived({ parent, workspace: session as never, archived }, context);
		await archive(true);
		// Its worker is gone, and it was archived a while ago.
		const store = join(dataDir, "workers", session, "store.sqlite");
		await until("its worker gone", async () => {
			const before = (await stat(store)).mtimeMs;
			await sleep(1_000);
			return (await stat(store)).mtimeMs === before;
		});
		const old = new Date(Date.now() - 3_600_000);
		for (const file of [store, `${store}-wal`]) await utimes(file, old, old).catch(() => {});

		// Named as the place, the bucket is opened, but the Pi is not backed up.
		await backUpTo(s3, dataDir, false);
		await until("the bucket named", async () => (await s3.signIns()) > 0);
		await sleep(3_000);
		assert.deepEqual([...s3.objects.keys()], []);

		await backUpTo(s3, dataDir);
		await until("the archived session at the bucket", () => headOf(s3, session) !== undefined);
		const archivedAt = headOf(s3, session);

		await archive(false);
		await addTo(server, session, [{ user: "said after it came back" }]);
		await until("what was said since at the bucket", () => headOf(s3, session) !== archivedAt);
		const pulled = join(folder, "store.sqlite");
		await until("both in the backup", async () => {
			await rm(pulled, { force: true });
			await pullTo(s3.settings, session, pulled);
			return /said before the archive.*said after it came back/.test(saidIn(pulled));
		});
	}));

test("e2e: backups go on after Pi restarts", async () => {
	const s3 = await fakeS3();
	let server = await testServer({ plugins: plugins("answer-actions", "fork-chat", "s3-backup") }, context);
	try {
		const session = await makeChat(server, "Before", null as never, [{ user: "said before the restart" }]);
		await backUpTo(s3, (await server.host.registry(ServerRuntime, context)).value.dataDir);
		await until("the session at the bucket", () => headOf(s3, session) !== undefined);
		server = await server.restart(context);
		const before = headOf(s3, session);
		await addTo(server, session, [{ user: "said after the restart" }]);
		await until("what was said since at the bucket", () => headOf(s3, session) !== before);
	} finally {
		await server.close(context);
		await s3.close();
	}
});
