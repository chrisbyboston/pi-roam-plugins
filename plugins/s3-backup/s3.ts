// The three S3 requests a backup needs, signed with a profile of the AWS config. (The AWS SDK doesn't bundle into a
// plugin: it uses `import()`, which Pi Roam refuses.) A failed one is not tried again here: Pi does that.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Context } from "@earendil-works/pi-roam/v1";
import { type Credentials, signed } from "./sign.ts";

/** A bucket, how to sign in to it, and where it is when that isn't AWS. */
export type BucketSettings = {
	readonly bucket: string;
	readonly region: string;
	readonly profile: string;
	readonly endpoint?: string | undefined;
};

/** S3's refusal of a request, `name` its code (`AccessDenied`). */
export class S3Error extends Error {
	constructor(name: string, status: number) {
		super(`S3 answered ${status}`);
		this.name = name;
	}
}

/** Signed in anew this long before the credentials end. */
const RENEW_MS = 5 * 60_000;

/** Credentials that never end are read again this often: they may have been changed. */
const KEEP_MS = 60 * 60_000;

type SignedIn = { readonly credentials: Credentials; readonly until: number };

export class Bucket {
	#settings: BucketSettings;
	#signedIn: Promise<SignedIn> | undefined;

	constructor(settings: BucketSettings) {
		this.#settings = settings;
	}

	/** Goes on with the sign-in of `other`, the same bucket. */
	signInAs(other: Bucket): void {
		this.#settings = other.#settings;
		this.#signedIn = other.#signedIn;
	}

	/** The object `key`, or `range` of it (empty past its end); `undefined` when there is none. */
	async get(key: string, range: string | undefined, context: Context): Promise<Uint8Array | undefined> {
		const response = await this.#send(key, { headers: range === undefined ? {} : { range } }, context);
		if (response.ok) return new Uint8Array(await response.arrayBuffer());
		const error = await refusalOf(response);
		if (error.name === "NoSuchKey") return undefined;
		if (error.name === "InvalidRange") return new Uint8Array();
		throw error;
	}

	/** Writes the object `key` whole; with `isNew`, only where there is none. */
	async put(key: string, body: Uint8Array<ArrayBuffer>, isNew: boolean, context: Context): Promise<void> {
		const headers: Record<string, string> = isNew ? { "if-none-match": "*" } : {};
		const response = await this.#send(key, { method: "PUT", body, headers }, context);
		if (!response.ok) throw await refusalOf(response);
	}

	/** What is right below `prefix`: the objects' keys and the "folders", which end in `/`. */
	async list(prefix: string, context: Context): Promise<string[]> {
		const names: string[] = [];
		for (let token: string | undefined = ""; token !== undefined; ) {
			const query = new URLSearchParams({ "list-type": "2", "encoding-type": "url", delimiter: "/", prefix });
			if (token !== "") query.set("continuation-token", token);
			const response = await this.#send(`?${query}`, {}, context);
			if (!response.ok) throw await refusalOf(response);
			const page = await response.text();
			for (const [, , name] of page.matchAll(/<(Key|CommonPrefixes><Prefix)>([^<]*)</g))
				names.push(decodeURIComponent(name!.replaceAll("+", " ")));
			token = /<NextContinuationToken>([^<]*)</.exec(page)?.[1];
		}
		return names;
	}

	async #send(path: string, request: S3Request, context: Context): Promise<Response> {
		const { bucket, region, endpoint } = this.#settings;
		// By path, not by host name: AWS's certificate covers no bucket with a dot in its name.
		const root = `${endpoint ?? `https://s3.${region}.amazonaws.com`}/${bucket}`;
		const url = new URL(`${root}/${path}`);
		const { method = "GET", body, headers = {} } = request;
		const credentials = await this.#credentials();
		return fetch(url, {
			method,
			headers: signed({ method, url, headers, body, region, credentials, at: new Date() }),
			...(body === undefined ? {} : { body }),
			signal: context.abortSignal ?? null,
		});
	}

	/** The credentials signed in with now; requests made while it signs in wait for the one sign-in. */
	async #credentials(): Promise<Credentials> {
		const held = this.#signedIn;
		if (held !== undefined) {
			const { credentials, until } = await held;
			if (Date.now() < until) return credentials;
		}
		// Another request may have begun the next sign-in while this one waited.
		if (this.#signedIn === held) {
			const next = this.#signIn();
			this.#signedIn = next;
			// A failed sign-in is not kept: the next request tries again.
			next.catch(() => {
				if (this.#signedIn === next) this.#signedIn = undefined;
			});
		}
		return (await this.#signedIn!).credentials;
	}

	/** Asks the AWS CLI, which knows every way a profile may sign in. */
	async #signIn(): Promise<SignedIn> {
		const command = ["configure", "export-credentials", "--profile", this.#settings.profile, "--format", "process"];
		const { stdout } = await promisify(execFile)("aws", command, { timeout: 30_000 });
		const { AccessKeyId, SecretAccessKey, SessionToken, Expiration } = JSON.parse(stdout);
		return {
			credentials: { id: AccessKeyId, secret: SecretAccessKey, token: SessionToken },
			until: Expiration === undefined ? Date.now() + KEEP_MS : Date.parse(Expiration) - RENEW_MS,
		};
	}
}

type S3Request = {
	readonly method?: "PUT";
	readonly headers?: Record<string, string>;
	readonly body?: Uint8Array<ArrayBuffer>;
};

async function refusalOf(response: Response): Promise<S3Error> {
	return new S3Error(/<Code>([^<]*)</.exec(await response.text())?.[1] ?? "S3Error", response.status);
}
