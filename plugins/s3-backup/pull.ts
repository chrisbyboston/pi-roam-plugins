#!/usr/bin/env node
// Brings one session's store back from the bucket, also one deleted in Pi, as a SQLite file:
//
//   node pull.ts <session id> <new file> [pi.json]
//
// Where the backups are and how to sign in is read from the backup target in pi.json (by default the default Pi's).

import { copyFile, mkdtemp, open, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { BACKGROUND_CONTEXT, sqliteBackend } from "@earendil-works/pi-roam/v1";
import {
	FileSyncStateStore,
	NodeExecutionEnv,
	openNodeSqliteDatabase,
	pullSession,
} from "@earendil-works/pi-roam/v1/server";
import { Bucket } from "./s3.ts";
import { remoteOf, type S3Settings } from "./s3-target.ts";

/** Writes session `session` as backed up at `settings` to the new file `path`; its last commit. */
export async function pullTo(settings: S3Settings, session: string, path: string): Promise<number> {
	const context = BACKGROUND_CONTEXT;
	const scratch = await mkdtemp(join(tmpdir(), "s3-backup-pull-"));
	try {
		const remote = remoteOf(new Bucket(settings), settings.prefix);
		if ((await remote.list(session, context)).batches.length === 0)
			throw new Error(`no backup of session ${session} at s3://${settings.bucket}/${settings.prefix}`);
		// Its name at once, so nothing there is replaced; its content once it is whole.
		await (await open(path, "wx", 0o600)).close();
		try {
			const pulled = join(scratch, "store.sqlite");
			const { store, head } = await pullSession({
				sessionId: session,
				store: remote,
				local: { kind: "empty", backend: sqliteBackend(await openNodeSqliteDatabase(pulled)) },
				state: new FileSyncStateStore(new NodeExecutionEnv({ cwd: scratch }), scratch),
				context,
			});
			await store.close(context);
			await copyFile(pulled, path);
			return head;
		} catch (error) {
			await rm(path);
			throw error;
		}
	} finally {
		await rm(scratch, { recursive: true, force: true });
	}
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const [session, path, config = join(homedir(), ".config/pi/server/default/pi.json")] = process.argv.slice(2);
	if (session === undefined || path === undefined) throw new Error("usage: pull.ts <session id> <new file> [pi.json]");
	const target = JSON.parse(await readFile(config, "utf8")).kinds?.["pi.backup.backup"]?.value?.target;
	if (target?.type !== "s3") throw new Error(`${config} sets no S3 backup`);
	console.log(`${path}: ${session} as of commit ${await pullTo(target.settings, session, path)}`);
}
