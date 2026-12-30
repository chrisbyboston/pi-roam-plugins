// What Pi's backup relies on at the target beyond the files: it answers why it can't be used and works again later,
// never deletes, never replaces another writer's slot, and reads large files back whole.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { checkValue, BACKGROUND_CONTEXT as context, type SessionId } from "@earendil-works/pi-roam/v1";
import { Bucket } from "../s3.ts";
import { S3Files } from "../s3-files.ts";
import { S3Settings, s3Target } from "../s3-target.ts";
import { type FakeS3, fakeS3 } from "./fake-s3.ts";

let s3: FakeS3;
before(async () => {
	s3 = await fakeS3();
});
after(() => s3.close());

test("a bucket that refuses is unreachable with why, and opens once it answers", async () => {
	const { type } = s3Target(() => "this-pi");
	try {
		s3.down = true;
		const refused = await type.open(s3.settings, context);
		assert.equal(refused.kind, "unreachable");
		assert.match(JSON.stringify(refused), /AccessDenied/);
		s3.down = false;
		const opened = await type.open(s3.settings, context);
		assert.equal(opened.kind, "open");
		assert.equal(opened.kind === "open" && opened.target.device, "this-pi");
	} finally {
		s3.down = false;
	}
});

test("deleting a session leaves its backup, and no file at the bucket is ever deleted", async () => {
	const { type } = s3Target(() => "this-pi");
	const opened = await type.open(s3.settings, context);
	assert(opened.kind === "open");
	await opened.target.remote.putMeta("gone", { name: "kept" }, context);
	await opened.target.deleteSession("gone" as SessionId, context);
	assert.deepEqual(await opened.target.remote.getMeta("gone", context), { name: "kept" });
	const removed = await new S3Files(new Bucket(s3.settings)).remove("backups/pi/gone/meta.json");
	assert.equal(removed.ok, false);
	assert.deepEqual(s3.others, []);
});

test("a slot another writer made is not replaced", async () => {
	const files = new S3Files(new Bucket(s3.settings));
	const slot = "backups/pi/raced/slots/0000000000000000.json";
	s3.objects.set(slot, Buffer.from("theirs"));
	await files.writeFile(`${slot}.tmp`, "ours");
	const renamed = await files.renameFile(`${slot}.tmp`, slot, context);
	assert.equal(!renamed.ok && renamed.error.name, "PreconditionFailed");
	assert.equal(s3.objects.get(slot)?.toString(), "theirs");
});

test("two uploads of a session at the same time never mix, also signed in differently: a slot names its own body", async () => {
	const { type } = s3Target(() => "this-pi");
	const upload = async (to: number) => {
		const opened = await type.open({ ...s3.settings, profile: `profile-${to}` }, context);
		assert(opened.kind === "open");
		async function* body() {
			yield Buffer.from(`up to ${to}`);
		}
		return opened.target.remote.putBatch("both", 0, to, "this-pi", body(), context);
	};
	for (let round = 0; round < 20; round++) {
		for (const key of [...s3.objects.keys()]) if (key.includes("/both/")) s3.objects.delete(key);
		const answers = await Promise.all([upload(10), upload(12)]);
		assert.deepEqual(answers.map((answer) => answer.type).sort(), ["created", "exists"]);
		const at = (path: string) => s3.objects.get(`${s3.settings.prefix}/both/${path}`)!.toString();
		const { to } = JSON.parse(at("slots/0000000000000000.json"));
		assert.equal(at("batches/0000000000000000.batch"), `up to ${to}`);
	}
});

test("a prefix that would name other keys in a URL is refused", () => {
	const wrong = (prefix: string) => checkValue(S3Settings, { ...s3.settings, prefix }) !== undefined;
	assert.deepEqual(["backups/pi", "pi", "a.b/c_d-1"].filter(wrong), []);
	const refused = ["", "/pi", "pi/", "a//b", "a#b", "a?b", "../b", "a/./b", "a b", "a%2Fb"];
	assert.deepEqual(refused.filter(wrong), refused);
});

test("a file larger than one request reads back whole, also when it ends where a request does", async () => {
	const files = new S3Files(new Bucket(s3.settings));
	for (const size of [8 * 1024 * 1024, 20_000_001]) {
		const bytes = randomBytes(size);
		s3.objects.set("large", bytes);
		const opened = await files.openBinaryReader("large", undefined, context);
		assert(opened.ok);
		const parts: Uint8Array[] = [];
		for (let at = 0; ; ) {
			const read = await opened.value.read(at, 256 * 1024, context);
			assert(read.ok);
			if (read.value.length === 0) break;
			parts.push(read.value);
			at += read.value.length;
		}
		assert(Buffer.concat(parts).equals(bytes));
	}
});

test("signing in another way is the same place; another prefix is another", () => {
	const { type } = s3Target(() => "this-pi");
	assert.equal(type.samePlace(s3.settings, { ...s3.settings, profile: "renamed" }), true);
	assert.equal(type.samePlace(s3.settings, { ...s3.settings, prefix: "other" }), false);
});

test("signs in once for requests at the same time, and again shortly before the credentials end", async () => {
	const minutes = (n: number) => new Date(Date.now() + n * 60_000);
	const asked = async (bucket: Bucket) => {
		const before = await s3.signIns();
		await Promise.all([1, 2, 3].map(() => bucket.list("backups/", context)));
		return (await s3.signIns()) - before;
	};
	await s3.credentialsEnd(minutes(60));
	const lasting = new Bucket(s3.settings);
	assert.deepEqual([await asked(lasting), await asked(lasting)], [1, 0]);
	await s3.credentialsEnd(minutes(1));
	const ending = new Bucket(s3.settings);
	await asked(ending);
	assert((await asked(ending)) > 0);
});
