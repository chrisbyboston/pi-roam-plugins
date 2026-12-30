// Archived sessions' backups. Pi uploads a session only from its running worker and never starts an archived one's, so
// what was archived before backups were on would never be backed up. Their stores are frozen: a copy of each is uploaded
// here, from where its backup ends. A session taken out of the archive goes on from there: its worker finds the slots
// this Pi made.

import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
// machine-paths: session workers' own folders on the machine Pi Roam runs on, never a workspace file.
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { type Context, openStore, sqliteBackend } from "@earendil-works/pi-roam/v1";
import { openNodeSqliteDatabase, type SessionSyncStore, uploadSession } from "@earendil-works/pi-roam/v1/server";

/** A store changed since then may still have its worker, ending with an upload of its own. */
const QUIET_MS = 10 * 60_000;

/** Where backups go, and as which device. */
export type Place = {
	/** Tells one place from another. */
	readonly name: string;
	readonly remote: SessionSyncStore;
	/** This Pi's, which its slots carry. */
	device(): string;
	/** Where `session`'s backup ends, as `FileSystemSyncRemote` keeps it, and which device's slot ends it; `undefined` without one. */
	headOf(session: string, context: Context): Promise<{ readonly head: number; readonly device: string } | undefined>;
};

export class ArchivedSessions {
	/** The folder of the sessions' folders. */
	readonly #workers: string;
	readonly #archived: (sessions: readonly string[], context: Context) => Promise<ReadonlySet<string>>;
	/** Each store as it was when it was last found backed up, by place and session. */
	readonly #done = new Map<string, string>();

	constructor(
		workers: string,
		archived: (sessions: readonly string[], context: Context) => Promise<ReadonlySet<string>>,
	) {
		this.#workers = workers;
		this.#archived = archived;
	}

	/**
	 * Uploads what `place` lacks of every archived session, while `active()`; one that fails is reported and tried at the
	 * next call.
	 */
	async upload(
		place: Place,
		active: () => boolean,
		failed: (session: string, error: unknown) => void,
		context: Context,
	): Promise<void> {
		const sessions = await readdir(this.#workers);
		const archived = await this.#archived(sessions, context);
		for (const session of sessions) {
			context.abortSignal?.throwIfAborted();
			if (!archived.has(session)) continue;
			try {
				const key = `${place.name}/${session}`;
				const now = await stateOf(join(this.#workers, session));
				if (now === undefined || this.#done.get(key) === now) continue;
				// Asked again: uploading the ones before took a while, and its worker may run by now.
				if (!(await this.#archived([session], context)).has(session)) continue;
				if (!(await uploadCopy(join(this.#workers, session), session, place, active, context))) return;
				this.#done.set(key, now);
			} catch (error) {
				context.abortSignal?.throwIfAborted();
				failed(session, error);
			}
		}
	}
}

/** What tells one state of the store in `dir` from another; `undefined` without one, or while it may still change. */
async function stateOf(dir: string): Promise<string | undefined> {
	const [store, log] = await Promise.all(
		["store.sqlite", "store.sqlite-wal"].map((name) => stat(join(dir, name)).catch(() => undefined)),
	);
	if (store === undefined) return undefined;
	// An empty log holds no change: reading the store makes one.
	const files = log === undefined || log.size === 0 ? [store] : [store, log];
	if (Date.now() - Math.max(...files.map((file) => file.mtimeMs)) < QUIET_MS) return undefined;
	return files.map((file) => `${file.mtimeMs}:${file.size}`).join();
}

/** Uploads what `place` lacks of the store in `dir`; `false` when it stopped because it is no longer `active()`. */
async function uploadCopy(
	dir: string,
	session: string,
	place: Place,
	active: () => boolean,
	context: Context,
): Promise<boolean> {
	const scratch = await mkdtemp(join(tmpdir(), "s3-backup-archived-"));
	try {
		const copy = join(scratch, "store.sqlite");
		const original = new DatabaseSync(join(dir, "store.sqlite"), { readOnly: true, timeout: 5000 });
		try {
			await backup(original, copy);
		} finally {
			original.close();
		}
		const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(copy)), context);
		try {
			// As a worker does once the Pi is backed up; with none before, the store goes up whole.
			await store.setOutbox(true, context);
			const ended = await place.headOf(session, context);
			if (ended !== undefined && ended.device !== place.device()) throw new Error("another Pi went on with it");
			let stopped = false;
			const putBatch: Place["remote"]["putBatch"] = async (...batch) => {
				stopped = !active();
				if (stopped) throw new Error("no longer backed up here");
				return place.remote.putBatch(...batch);
			};
			let state = ended === undefined ? undefined : { syncedHead: ended.head };
			const uploading = uploadSession({
				sessionId: session,
				device: place.device(),
				source: store,
				store: { putBatch },
				state: {
					get: async () => state,
					set: async (_session, next) => {
						state = next as typeof state;
					},
					delete: async () => {
						state = undefined;
					},
				},
				context,
			});
			const uploaded = await uploading.catch((error) => {
				if (stopped) return undefined;
				throw error;
			});
			if (uploaded === undefined) return false;
			if (uploaded.type !== "uploaded" && uploaded.type !== "idle")
				throw new Error(`its backup can't be continued: ${uploaded.type}`);
			return true;
		} finally {
			await store.close(context);
		}
	} finally {
		await rm(scratch, { recursive: true, force: true });
	}
}
