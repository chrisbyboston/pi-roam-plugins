// AWS Signature Version 4 for a request to S3
// (https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html). The body's hash is signed, so S3
// refuses a body that isn't the one sent.

import { createHash, createHmac } from "node:crypto";

export type Credentials = {
	readonly id: string;
	readonly secret: string;
	/** Of credentials that end. */
	readonly token?: string | undefined;
};

export type Unsigned = {
	readonly method: string;
	/** Its path holds nothing that needs encoding but what is encoded already. */
	readonly url: URL;
	/** By lowercase name. */
	readonly headers: Readonly<Record<string, string>>;
	readonly body?: Uint8Array | undefined;
	readonly region: string;
	readonly credentials: Credentials;
	readonly at: Date;
};

/** The headers to send `request` with: its own and those that sign it. */
export function signed({ method, url, headers, body, region, credentials, at }: Unsigned): Record<string, string> {
	const time = at.toISOString().replace(/[-:]|\.\d+/g, "");
	const day = time.slice(0, 8);
	const hash = sha256(body ?? "");
	const own: Record<string, string> = {
		...headers,
		"x-amz-content-sha256": hash,
		"x-amz-date": time,
		...(credentials.token === undefined ? {} : { "x-amz-security-token": credentials.token }),
	};
	const all = Object.entries({ ...own, host: url.host }).sort(byName);
	const names = all.map(([name]) => name).join(";");
	const query = [...url.searchParams].map(([name, value]): [string, string] => [encoded(name), encoded(value)]);
	const canonical = [
		method,
		url.pathname,
		query
			.sort(byName)
			.map(([name, value]) => `${name}=${value}`)
			.join("&"),
		...all.map(([name, value]) => `${name}:${value}`),
		"",
		names,
		hash,
	].join("\n");
	const scope = `${day}/${region}/s3/aws4_request`;
	const key = [day, region, "s3", "aws4_request"].reduce<string | Buffer>(hmac, `AWS4${credentials.secret}`);
	const signature = hmac(key, ["AWS4-HMAC-SHA256", time, scope, sha256(canonical)].join("\n")).toString("hex");
	const authorization = `AWS4-HMAC-SHA256 Credential=${credentials.id}/${scope},SignedHeaders=${names},Signature=${signature}`;
	return { ...own, authorization };
}

const byName = ([a]: [string, string], [b]: [string, string]) => (a < b ? -1 : a > b ? 1 : 0);

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

const hmac = (key: string | Buffer, text: string): Buffer => createHmac("sha256", key).update(text).digest();

/** As `encodeURIComponent`, and the five it leaves that AWS encodes. */
const encoded = (text: string) =>
	encodeURIComponent(text).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
