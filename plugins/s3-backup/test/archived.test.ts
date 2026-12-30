// What is uploaded of archived sessions, over stores as Pi keeps them: only archived ones, only what the bucket lacks,
// nothing once backups are off, and never a store that may still be changing.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context, openStore, sqliteBackend } from "@earendil-works/pi-roam/v1";
import { openNodeSqliteDatabase } from "@earendil-works/pi-roam/v1/server";
import { createModels, createRegistry, Harness, StoreStorage } from "@earendil-works/pi-roam/v1/worker";
import { ArchivedSessions, type Place } from "../archived.ts";
import { s3Target } from "../s3-target.ts";
import { type FakeS3, fakeS3 } from "./fake-s3.ts";

async function withSessions(
	check: (upload: (active?: () => boolean) => Promise<string[]>, s3: FakeS3, workers: string, place: Place) => unknown,
): Promise<void> {
	const s3 = await fakeS3();
	const workers = await mkdtemp(join(tmpdir(), "s3-backup-archived-test-"));
	try {
		for (const session of ["archived-1", "archived-2", "live"]) {
			await mkdir(join(workers, session));
			const store = await openStore(
				sqliteBackend(await openNodeSqliteDatabase(join(workers, session, "store.sqlite"))),
				context,
			);
			const storage = await StoreStorage.open(store, "pi.harness.durable", context);
			const harness = await Harness.open(storage, { models: createModels(), registry: createRegistry() }, context);
			await harness.root(context);
			await harness.close(context);
			await store.close(context);
			await quiet(workers, session);
		}
		const place = await s3Target(() => "this-pi").place(s3.settings, context);
		const sessions = new ArchivedSessions(
			workers,
			async (all) => new Set(all.filter((name) => name.startsWith("archived"))),
		);
		const upload = async (active = () => true) => {
			const failed: string[] = [];
			await sessions.upload(place, active, (session, error) => failed.push(`${session}: ${error}`), context);
			return failed;
		};
		await check(upload, s3, workers, place);
	} finally {
		await s3.close();
		await rm(workers, { recursive: true, force: true });
	}
}

/** Makes `session`'s store one that last changed an hour ago. */
async function quiet(workers: string, session: string): Promise<void> {
	const then = new Date(Date.now() - 3_600_000);
	await utimes(join(workers, session, "store.sqlite"), then, then);
}

const backedUp = (s3: FakeS3) =>
	[...s3.objects.keys()].flatMap((key) => /\/([^/]+)\/head\.json$/.exec(key)?.[1] ?? []).sort();

test("archived sessions go up, live ones are Pi's own to upload, and nothing goes up twice", () =>
	withSessions(async (upload, s3) => {
		assert.deepEqual(await upload(), []);
		assert.deepEqual(backedUp(s3), ["archived-1", "archived-2"]);
		const before = new Map(s3.objects);
		assert.deepEqual(await upload(), []);
		assert.deepEqual(s3.objects, before);
	}));

test("asked before every write: once backups are off nothing more goes up, and the rest does once they are on", () =>
	withSessions(async (upload, s3) => {
		assert.deepEqual(await upload(() => false), []);
		assert.deepEqual(backedUp(s3), []);
		let writes = 0;
		assert.deepEqual(await upload(() => writes++ === 0), []);
		assert.equal(backedUp(s3).length, 1);
		await upload();
		assert.deepEqual(backedUp(s3), ["archived-1", "archived-2"]);
	}));

test("a store changed a moment ago waits", () =>
	withSessions(async (upload, s3, workers) => {
		await utimes(join(workers, "archived-1", "store.sqlite"), new Date(), new Date());
		await upload();
		assert.deepEqual(backedUp(s3), ["archived-2"]);
		await quiet(workers, "archived-1");
		await upload();
		assert.deepEqual(backedUp(s3), ["archived-1", "archived-2"]);
	}));

test("a session another Pi went on with is reported and left as it is, and the rest go up", () =>
	withSessions(async (upload, s3, _workers, place) => {
		async function* body() {
			yield Buffer.from("theirs");
		}
		await place.remote.putBatch("archived-1", 0, 5, "another-pi", body(), context);
		const failed = await upload();
		assert.equal(failed.length, 1);
		assert.match(failed[0]!, /^archived-1: .*another Pi/);
		assert.deepEqual(backedUp(s3), ["archived-1", "archived-2"]);
	}));
