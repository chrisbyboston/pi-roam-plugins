// A bucket as the few file operations Pi's folder backup writes through (`SyncFileSystem`), so a backup in S3 has the
// layout of one in a folder: `aws s3 sync` makes it a folder `pi-roam restore --from` takes.
// S3 has no rename and no half-written object: a file is held here while it is written under its temporary name, and
// goes up whole when it is renamed into place. Nothing is ever deleted at the bucket.

import type { Context } from "@earendil-works/pi-roam/v1";
import type { SyncFileSystem } from "@earendil-works/pi-roam/v1/server";
import type { Bucket } from "./s3.ts";

/** An operation's outcome, as `SyncFileSystem` answers it. */
type FileResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: Error };

type FileInfo = { readonly name: string; readonly kind: "file" | "directory" };

/** How much of an object is asked for at a time when it is read back in pieces. */
const WINDOW = 8 * 1024 * 1024;

/** A slot says which upload continues a session: made once and never replaced, also by another Pi writing here. */
const SLOT = /\/slots\/\d+\.json$/;

export class S3Files implements SyncFileSystem {
	readonly #bucket: Bucket;
	/** Files being written, by their temporary path. */
	readonly #drafts = new Map<string, Uint8Array[]>();

	constructor(bucket: Bucket) {
		this.#bucket = bucket;
	}

	async joinPath(parts: string[]): Promise<FileResult<string>> {
		return ok(parts.join("/"));
	}

	async readBinaryFile(path: string, context: Context): Promise<FileResult<Uint8Array>> {
		return this.#get(path, undefined, context);
	}

	async readTextFile(path: string, context: Context): Promise<FileResult<string>> {
		const read = await this.readBinaryFile(path, context);
		return read.ok ? ok(new TextDecoder().decode(read.value)) : read;
	}

	async openBinaryReader(path: string, _options: unknown, context: Context) {
		let start = 0;
		const first = await this.#get(path, `bytes=0-${WINDOW - 1}`, context);
		if (!first.ok) return first;
		let bytes = first.value;
		return ok({
			read: async (offset: number, length: number, context: Context): Promise<FileResult<Uint8Array>> => {
				if (offset < start || offset >= start + bytes.length) {
					// A window that came back short was the object's last.
					if (offset >= start + bytes.length && bytes.length < WINDOW) return ok(new Uint8Array());
					const next = await this.#get(path, `bytes=${offset}-${offset + WINDOW - 1}`, context);
					if (!next.ok) return next;
					start = offset;
					bytes = next.value;
				}
				return ok(bytes.subarray(offset - start, offset - start + length));
			},
			close: async () => {},
		});
	}

	async writeFile(path: string, content: string | Uint8Array): Promise<FileResult<void>> {
		this.#drafts.set(path, [bytesOf(content)]);
		return ok(undefined);
	}

	async appendFile(path: string, content: string | Uint8Array): Promise<FileResult<void>> {
		const draft = this.#drafts.get(path);
		if (draft === undefined) return failed(new Error(`S3 backup: ${path} is not being written`));
		draft.push(bytesOf(content));
		return ok(undefined);
	}

	/** Uploads what was written as `source` to `destination`. */
	async renameFile(source: string, destination: string, context: Context): Promise<FileResult<void>> {
		const draft = this.#drafts.get(source);
		if (draft === undefined) return failed(new Error(`S3 backup: ${source} was not written`));
		this.#drafts.delete(source);
		return asked(() => this.#bucket.put(destination, Buffer.concat(draft), SLOT.test(destination), context));
	}

	/** Drops a file still being written; one at the bucket stays. */
	async remove(path: string): Promise<FileResult<void>> {
		return this.#drafts.delete(path) ? ok(undefined) : failed(new Error(`S3 backup: ${path} is kept, never deleted`));
	}

	async listDir(path: string, context: Context): Promise<FileResult<FileInfo[]>> {
		const prefix = `${path}/`;
		return asked(async () =>
			(await this.#bucket.list(prefix, context)).map((key) =>
				key.endsWith("/")
					? { name: key.slice(prefix.length, -1), kind: "directory" }
					: { name: key.slice(prefix.length), kind: "file" },
			),
		);
	}

	// A folder is only a key's beginning, and an upload S3 answered is on disk.
	async createDir(): Promise<FileResult<void>> {
		return ok(undefined);
	}
	async flushFile(): Promise<FileResult<void>> {
		return ok(undefined);
	}
	async flushDir(): Promise<FileResult<void>> {
		return ok(undefined);
	}

	async #get(path: string, range: string | undefined, context: Context): Promise<FileResult<Uint8Array>> {
		const read = await asked(() => this.#bucket.get(path, range, context));
		if (!read.ok) return read;
		if (read.value !== undefined) return ok(read.value);
		return failed(Object.assign(new Error(`S3 backup: no ${path}`), { code: "not_found" }));
	}
}

async function asked<T>(work: () => Promise<T>): Promise<FileResult<T>> {
	try {
		return ok(await work());
	} catch (error) {
		return failed(error instanceof Error ? error : new Error(String(error)));
	}
}

function bytesOf(content: string | Uint8Array): Uint8Array {
	return typeof content === "string" ? new TextEncoder().encode(content) : content;
}

function ok<T>(value: T): FileResult<T> {
	return { ok: true, value };
}

function failed(error: Error): FileResult<never> {
	return { ok: false, error };
}
