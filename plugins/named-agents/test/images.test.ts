import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { NodeExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import { readImages } from "../images.ts";

test("worker images are explicit, bounded regular files of a supported type", async (t) => {
	const cwd = await mkdtemp(join(tmpdir(), "delegate-images-"));
	t.after(() => rm(cwd, { recursive: true, force: true }));
	const env = new NodeExecutionEnv({ cwd });
	const read = (paths: string[]) => readImages(env, paths, BACKGROUND_CONTEXT);
	const png = Buffer.from(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
		"base64",
	);
	await writeFile(join(cwd, "example"), png);
	await writeFile(join(cwd, "notes.png"), "not an image");
	await symlink("example", join(cwd, "link"));
	assert.deepEqual(await read([]), []);
	assert.deepEqual(await read(["example"]), [{ type: "image", mimeType: "image/png", data: png.toString("base64") }]);
	await assert.rejects(read(["notes.png"]), /PNG/);
	await assert.rejects(read(["link"]));
	await truncate(join(cwd, "example"), 8 * 1024 * 1024 + 1);
	await assert.rejects(read(["example"]), /8 MiB/);
});
