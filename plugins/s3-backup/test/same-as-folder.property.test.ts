// A backup in a bucket is the backup Pi writes to a folder: the same uploads, in any order and with any repeats, get the
// same answers from both and leave the same files, so what restores from a folder restores from a copy of the bucket.

import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { FileSystemSyncRemote, NodeExecutionEnv } from "@earendil-works/pi-roam/v1/server";
import { Bucket } from "../s3.ts";
import { remoteOf } from "../s3-target.ts";
import { fakeS3 } from "./fake-s3.ts";

function random(seed: number): (below: number) => number {
	let state = seed;
	return (below) => {
		state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
		return Math.floor((state / 2 ** 32) * below);
	};
}

async function* bodyOf(chunks: readonly Uint8Array[]) {
	yield* chunks;
}

/** Every file below `root` by its path there; the times in `head.json` left out, which are when each was written. */
async function filesIn(root: string): Promise<Record<string, string>> {
	const files: Record<string, string> = {};
	for (const entry of await readdir(root, { recursive: true, withFileTypes: true }))
		if (entry.isFile()) {
			const path = join(entry.parentPath, entry.name);
			files[path.slice(root.length + 1)] = untimed(await readFile(path));
		}
	return files;
}

const untimed = (bytes: Buffer) => bytes.toString("latin1").replace(/"at":\d+/, '"at":0');

test("property: uploads to a bucket answer and leave what the same uploads to a folder do", async () => {
	const s3 = await fakeS3();
	const folder = await mkdtemp(join(tmpdir(), "same-as-folder-"));
	try {
		const inBucket = remoteOf(new Bucket(s3.settings), s3.settings.prefix);
		const inFolder = new FileSystemSyncRemote(new NodeExecutionEnv({ cwd: folder }), folder);
		const next = random(20_261_229);
		const heads = new Map<string, number>();
		const answers = new Set<string>();
		for (let step = 0; step < 250; step++) {
			const session = `session-${next(5)}`;
			const head = heads.get(session) ?? 0;
			// Mostly the next slot; also one there already, and one past the end.
			const after = next(4) > 0 ? head : next(head + 3);
			const to = after + 1 + next(3);
			const device = `device-${next(2)}`;
			const chunks = Array.from({ length: next(4) }, () => Uint8Array.from({ length: next(2000) }, () => next(256)));
			const archive = next(5) === 0;
			const put = (remote: typeof inBucket) =>
				remote.putBatch(session, after, to, device, bodyOf(chunks), context, { archive });
			const answer = await put(inFolder);
			assert.deepEqual(await put(inBucket), answer, `step ${step}`);
			answers.add(answer.type);
			if (answer.type === "created") heads.set(session, to);
			if (next(10) === 0)
				for (const remote of [inBucket, inFolder]) await remote.putMeta(session, { name: `n${step}` }, context);
			if (next(10) === 0) {
				const read = async (remote: typeof inBucket) => {
					const parts: Uint8Array[] = [];
					for await (const part of (await remote.getBatch(session, after, context)) ?? []) parts.push(part);
					return Buffer.concat(parts).toString("latin1");
				};
				assert.equal(await read(inBucket), await read(inFolder));
				assert.deepEqual(await inBucket.list(session, context), await inFolder.list(session, context));
			}
		}
		assert.deepEqual([...answers].sort(), ["created", "exists", "not_head"]);

		const prefix = `${s3.settings.prefix}/`;
		const keys = [...s3.objects].map(([key, bytes]) => [key.slice(prefix.length), untimed(bytes)]);
		assert.deepEqual(Object.fromEntries(keys.sort()), await filesIn(folder));
		const summaries = async (remote: typeof inBucket) =>
			(await remote.sessions(undefined, context)).sessions.map(({ headAt: _, ...rest }) => rest);
		assert.deepEqual(await summaries(inBucket), await summaries(inFolder));
		assert.deepEqual(s3.others, [], "only reads and writes");
	} finally {
		await s3.close();
		await rm(folder, { recursive: true, force: true });
	}
});
