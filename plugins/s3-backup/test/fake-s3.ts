// S3 as far as this plugin asks for it, in memory: objects read whole or by range, written, made only if new, listed.

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { S3Settings } from "../s3-target.ts";

export type FakeS3 = {
	readonly settings: S3Settings;
	readonly objects: Map<string, Buffer>;
	/** Requests other than reading and writing: none is expected. */
	readonly others: string[];
	/** Refuses every request while set. */
	down: boolean;
	/** Makes the credentials signed in with from now on end at `at`. */
	credentialsEnd(at: Date): Promise<void>;
	/** How many times the AWS CLI was asked to sign in. */
	signIns(): Promise<number>;
	close(): Promise<void>;
};

/** Listings come back in pages this small, so paging is covered. */
const PAGE = 3;

export async function fakeS3(): Promise<FakeS3> {
	const objects = new Map<string, Buffer>();
	const others: string[] = [];
	const fake = { objects, others, down: false };
	const server = createServer(async (request, response) => {
		const url = new URL(request.url!, "http://s3");
		const key = decodeURIComponent(url.pathname).split("/").slice(2).join("/");
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(chunk);
		const answer = (status: number, body: string | Buffer = "") => response.writeHead(status).end(body);
		const refuse = (status: number, code: string) => answer(status, `<Error><Code>${code}</Code></Error>`);
		if (fake.down) return refuse(403, "AccessDenied");
		if (request.method === "PUT") {
			if (request.headers["if-none-match"] === "*" && objects.has(key)) return refuse(412, "PreconditionFailed");
			objects.set(key, Buffer.concat(chunks));
			return answer(200);
		}
		if (request.method !== "GET") {
			others.push(`${request.method} ${key}`);
			return answer(204);
		}
		if (url.searchParams.has("list-type")) return answer(200, listing(objects, url.searchParams));
		const object = objects.get(key);
		if (object === undefined) return refuse(404, "NoSuchKey");
		const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? "");
		if (range === null) return answer(200, object);
		if (Number(range[1]) >= object.length) return refuse(416, "InvalidRange");
		return answer(206, object.subarray(Number(range[1]), Number(range[2]) + 1));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	// A stand-in for the AWS CLI, so tests need none and never see this machine's sign-ins.
	const home = await mkdtemp(join(tmpdir(), "fake-s3-"));
	const file = (name: string) => join(home, name);
	const credentials = { AccessKeyId: "fake", SecretAccessKey: "fake", SessionToken: "fake" };
	await writeFile(file("credentials"), JSON.stringify(credentials));
	await writeFile(file("sign-ins"), "");
	await writeFile(file("aws"), `#!/bin/sh\necho >>${file("sign-ins")}\ncat ${file("credentials")}\n`, { mode: 0o700 });
	const path = process.env.PATH;
	process.env.PATH = `${home}:${path}`;
	const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	return Object.assign(fake, {
		settings: { bucket: "bucket", prefix: "backups/pi", region: "us-east-1", profile: "fake", endpoint },
		credentialsEnd: (at: Date) =>
			writeFile(file("credentials"), JSON.stringify({ ...credentials, Expiration: at.toISOString() })),
		signIns: async () => (await readFile(file("sign-ins"))).length,
		close: async () => {
			process.env.PATH = path;
			server.closeAllConnections();
			await new Promise((resolve) => server.close(resolve));
			await rm(home, { recursive: true, force: true });
		},
	});
}

/** The names right below the prefix asked for: objects and "folders", a page after the token. */
function listing(objects: ReadonlyMap<string, Buffer>, query: URLSearchParams): string {
	const prefix = query.get("prefix") ?? "";
	const names = new Set<string>();
	for (const key of objects.keys()) {
		if (!key.startsWith(prefix)) continue;
		const slash = key.indexOf("/", prefix.length);
		names.add(slash === -1 ? key : key.slice(0, slash + 1));
	}
	const after = query.get("continuation-token") ?? "";
	const left = [...names].sort().filter((name) => name > after);
	const page = left.slice(0, PAGE);
	const rows = page.map((name) =>
		name.endsWith("/")
			? `<CommonPrefixes><Prefix>${name}</Prefix></CommonPrefixes>`
			: `<Contents><Key>${name}</Key></Contents>`,
	);
	const more = left.length > PAGE ? `<NextContinuationToken>${page.at(-1)}</NextContinuationToken>` : "";
	return `<ListBucketResult>${rows.join("")}${more}</ListBucketResult>`;
}
