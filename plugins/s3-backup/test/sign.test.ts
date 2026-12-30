// The signature, against the examples AWS publishes with their results
// (https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html).

import assert from "node:assert/strict";
import { test } from "node:test";
import { signed } from "../sign.ts";

const example = {
	method: "GET",
	region: "us-east-1",
	credentials: { id: "AKIAIOSFODNN7EXAMPLE", secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" },
	at: new Date("2013-05-24T00:00:00Z"),
	headers: {},
};
const signatureOf = (headers: Record<string, string>) => /Signature=(\w+)$/.exec(headers.authorization!)?.[1];

test("signs AWS's own examples as AWS does: a ranged read, an upload, a listing", () => {
	const at = (path: string) => new URL(path, "https://examplebucket.s3.amazonaws.com");
	assert.equal(
		signatureOf(signed({ ...example, url: at("/test.txt"), headers: { range: "bytes=0-9" } })),
		"f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
	);
	assert.equal(
		signatureOf(
			signed({
				...example,
				method: "PUT",
				url: at("/test%24file.text"),
				headers: { date: "Fri, 24 May 2013 00:00:00 GMT", "x-amz-storage-class": "REDUCED_REDUNDANCY" },
				body: new TextEncoder().encode("Welcome to Amazon S3."),
			}),
		),
		"98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd",
	);
	assert.equal(
		signatureOf(signed({ ...example, url: at("/?max-keys=2&prefix=J") })),
		"34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7",
	);
});

test("credentials that end sign and send their token", () => {
	const url = new URL("https://bucket.s3.us-east-1.amazonaws.com/key");
	const headers = signed({ ...example, url, credentials: { ...example.credentials, token: "session" } });
	assert.equal(headers["x-amz-security-token"], "session");
	assert.match(headers.authorization!, /SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-security-token,/);
});
