// Reads an archived session's record. Its work is frozen: its worker's Durable is closed, and opening the store beside
// it would claim, migrate and write it. So the inspector's worker takes a copy into its own private folder and opens
// that read-only. One copy at a time, replaced when another store or a newer state of it is asked for.
import { rm, stat, writeFile } from "node:fs/promises";
// machine-paths: session workers' own folders on the machine Pi Roam runs on, never a workspace file.
import { dirname, join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import {
	BACKGROUND_CONTEXT,
	type Context,
	invalid,
	openStore,
	type SessionId,
	sqliteBackend,
} from "@earendil-works/pi-roam/v1";
import {
	type ConversationRecord,
	type Cursor,
	createModels,
	createRegistry,
	Harness,
	StoreStorage,
	type WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import type { Source } from "./diagnostics.ts";

/** The owner name of Durable's tables in a session's store (the harness plugin's). */
const OWNER = "pi.harness.durable";
type Values = SQLInputValue[];
/** A copy outlives the read that opened it. */
const KEPT = BACKGROUND_CONTEXT;

/** The copy as Chord's store takes a database: one operation or transaction at a time. */
function databaseOf(db: DatabaseSync): Parameters<typeof sqliteBackend>[0] {
	let last: Promise<unknown> = Promise.resolve();
	const queued = <T>(work: () => T | Promise<T>): Promise<T> => {
		const next = last.then(work);
		last = next.catch(() => undefined);
		return next;
	};
	const on = (run: <T>(work: () => T) => Promise<T>) => ({
		exec: (sql: string) => run(() => db.exec(sql)),
		run: (sql: string, ...values: Values) => run(() => void db.prepare(sql).run(...values)),
		runCounted: (sql: string, ...values: Values) => run(() => Number(db.prepare(sql).run(...values).changes)),
		get: <T extends object>(sql: string, ...values: Values) =>
			run(() => db.prepare(sql).get(...values) as T | undefined),
		all: <T extends object>(sql: string, ...values: Values) => run(() => db.prepare(sql).all(...values) as T[]),
	});
	return {
		...on(queued),
		transaction: (work) =>
			queued(async () => {
				db.exec("BEGIN IMMEDIATE");
				try {
					const result = await work(on(async (operation) => operation()));
					db.exec("COMMIT");
					return result;
				} catch (error) {
					db.exec("ROLLBACK");
					throw error;
				}
			}),
		close: () => queued(() => db.close()),
	};
}

type Opened = {
	readonly key: string;
	readonly durable: Harness;
	readonly records: (context: Context) => Promise<ConversationRecord[]>;
	close(): Promise<void>;
};

/** The archived sessions one inspector reads (see the file's head). */
export class ArchivedStores {
	#opened: Opened | undefined;
	#turn: Promise<unknown> = Promise.resolve();
	readonly #runtime: WorkerRuntime;

	constructor(runtime: WorkerRuntime) {
		this.#runtime = runtime;
	}

	/** Runs `read` on `session`'s record. One at a time, so no copy is replaced under a read. */
	read<T>(session: SessionId, read: (source: Source) => Promise<T>): Promise<T> {
		const next = this.#turn.then(async () => {
			const dir = join(dirname(this.#runtime.dir), session);
			const { durable, records } = await this.#open(join(dir, "store.sqlite"));
			return read({ durable, records, dir });
		});
		this.#turn = next.catch(() => undefined);
		return next;
	}

	/** Closes the copy and deletes it. */
	close(): Promise<void> {
		const next = this.#turn.then(() => this.#close());
		this.#turn = next.catch(() => undefined);
		return next;
	}

	async #close(): Promise<void> {
		const opened = this.#opened;
		this.#opened = undefined;
		await opened?.close();
	}

	async #open(path: string): Promise<Opened> {
		const found = await stat(path).catch(() => undefined);
		if (found === undefined) throw invalid("args", "The archived session's record isn't on this machine.");
		const key = `${path}:${found.mtimeMs}:${found.size}`;
		if (this.#opened?.key === key) return this.#opened;
		await this.#close();
		const copy = join(this.#runtime.dir, "inspected.sqlite");
		const remove = () =>
			Promise.all(["", "-wal", "-shm"].map((end) => rm(`${copy}${end}`, { force: true }))).then(() => undefined);
		await remove();
		// As private as the original: SQLite keeps an empty file's mode, and gives its WAL the same.
		await writeFile(copy, "", { mode: 0o600 });
		const original = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
		try {
			original.prepare("VACUUM INTO ?").run(copy);
		} finally {
			original.close();
		}
		const db = databaseOf(new DatabaseSync(copy));
		let close = async () => {
			await db.close();
			await remove();
		};
		try {
			const store = await openStore(sqliteBackend(db), KEPT);
			close = async () => {
				await store.close(KEPT);
				await remove();
			};
			const storage = await StoreStorage.open(store, OWNER, KEPT);
			// No model and no extension: a read-only harness runs nothing.
			const options = { models: createModels(), registry: createRegistry(), readOnly: true };
			const durable = await Harness.open(storage, options, KEPT);
			const closeStore = close;
			this.#opened = {
				key,
				durable,
				records: async (ctx) => {
					const found: ConversationRecord[] = [];
					let cursor: Cursor | undefined;
					do {
						const page = await storage.scanConversations({}, 200, cursor, ctx);
						found.push(...page.items);
						cursor = page.next;
					} while (cursor !== undefined);
					return found;
				},
				close: async () => {
					await durable.close(KEPT);
					await closeStore();
				},
			};
			return this.#opened;
		} catch (error) {
			await close();
			throw error;
		}
	}
}
