// Pictures and videos of X's, served from this Pi (`MEDIA_PATH`): its pages load nothing from elsewhere. Only addresses
// on X's own media hosts are fetched (`mediaAt`), and only for a Bookmarks reader. A video is read as its player asks for
// it, from one request to X as long as the player reads on.

import {
	type Ctx,
	type IdOf,
	isChordError,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	type StoreSelf,
} from "@earendil-works/pi-roam/v1";
import { Http, type HttpResponse, OneThing } from "@earendil-works/pi-roam/v1/server";
import { AccountKind, MEDIA_PATH } from "./contract.ts";
import { mediaAt } from "./x-hosts.ts";

/** A picture larger than this is no picture of a post. */
const PICTURE_MAX = 25 * 1024 * 1024;

const KINDS = /^(?:image|video)\//;

/** What X serves at an address never changes. */
const KEEP = { "Cache-Control": "private, max-age=31536000, immutable" };

/** Pi's URL tokens cover the path, not the query. Bind the whole X address (including sizing or video parameters)
 * to a single path segment, so the URL can never authorize a different file. */
export const mediaPath = (address: string): string => `${MEDIA_PATH}/${Buffer.from(address).toString("base64url")}`;

export function serveMedia(self: StoreSelf<PiRoamPrincipal>): void {
	const account = self.get(OneThing, { kind: AccountKind.name });
	self.contribute(Http, {
		routes: {
			[`GET ${MEDIA_PATH}/*`]: {
				handler: async (request, ctx) => {
					// Check Read again on every request, including a range or a direct authenticated fetch.
					const thing = account.thing.value;
					if (thing === "") return { kind: "error", status: 404 };
					try {
						const reader = await ctx.get(AccountKind.contract, {
							workspace: PI_WORKSPACE,
							thing: thing as IdOf<typeof AccountKind>,
						});
						if (reader.mediaUrl === undefined) return { kind: "error", status: 403 };
					} catch (error) {
						if (isChordError(error) && error.code === "forbidden") return { kind: "error", status: 403 };
						throw error;
					}
					const at = mediaAt(Buffer.from(request.params["*"] ?? "", "base64url").toString());
					if (at === undefined) return { kind: "error", status: 404 };
					return at.includes(".mp4") ? video(at, ctx) : picture(at, ctx);
				},
			},
		},
	});
}

async function picture(at: string, ctx: Ctx): Promise<HttpResponse> {
	const response = await ask(at, {}, ctx);
	const mime = response?.headers.get("content-type") ?? "";
	if (response?.status !== 200 || !KINDS.test(mime) || Number(response.headers.get("content-length")) > PICTURE_MAX) {
		await response?.body?.cancel();
		return { kind: "error", status: response?.status === 404 ? 404 : 502 };
	}
	const bytes = new Uint8Array(await response.arrayBuffer());
	return {
		kind: "bytes",
		mime,
		size: bytes.byteLength,
		inline: true,
		headers: KEEP,
		read: async (offset, length) => bytes.subarray(offset, offset + length),
	};
}

async function video(at: string, ctx: Ctx): Promise<HttpResponse> {
	const first = await ask(at, { Range: "bytes=0-0" }, ctx);
	await first?.body?.cancel();
	const size = Number(/\/(\d+)$/.exec(first?.headers.get("content-range") ?? "")?.[1]);
	if (first?.status !== 206 || !(size > 0)) return { kind: "error", status: first?.status === 404 ? 404 : 502 };
	const reader = new RangeReader(at, size);
	ctx.abortSignal?.addEventListener("abort", () => reader.close(), { once: true });
	return {
		kind: "bytes",
		mime: "video/mp4",
		size,
		ranges: true,
		inline: true,
		headers: KEEP,
		read: (offset, length, own) => reader.read(offset, length, own),
	};
}

/** Reads pieces of the file at an address, those that follow one another from one request. */
class RangeReader {
	readonly #at: string;
	readonly #size: number;
	#body: ReadableStreamDefaultReader<Uint8Array> | undefined;
	#rest: Uint8Array = new Uint8Array();
	#next = -1;

	constructor(at: string, size: number) {
		this.#at = at;
		this.#size = size;
	}

	async read(offset: number, length: number, ctx: Ctx): Promise<Uint8Array> {
		if (this.#body === undefined || offset !== this.#next) {
			this.close();
			const response = await ask(this.#at, { Range: `bytes=${offset}-${this.#size - 1}` }, ctx);
			if (response?.status !== 206 || response.body === null)
				throw new Error("bookmarks: X stopped serving a video");
			this.#body = response.body.getReader();
			this.#rest = new Uint8Array();
		}
		const parts: Uint8Array[] = [];
		let have = 0;
		while (have < length) {
			if (this.#rest.byteLength === 0) {
				const { value, done } = await this.#body.read();
				if (done) break;
				this.#rest = value;
			}
			const part = this.#rest.subarray(0, length - have);
			parts.push(part);
			have += part.byteLength;
			this.#rest = this.#rest.subarray(part.byteLength);
		}
		this.#next = offset + have;
		return new Uint8Array(Buffer.concat(parts));
	}

	close(): void {
		void this.#body?.cancel().catch(() => undefined);
		this.#body = undefined;
	}
}

const ask = (at: string, headers: Record<string, string>, ctx: Ctx): Promise<Response | undefined> =>
	fetch(at, {
		headers,
		redirect: "error",
		...(ctx.abortSignal === undefined ? {} : { signal: ctx.abortSignal }),
	}).catch(() => undefined);
