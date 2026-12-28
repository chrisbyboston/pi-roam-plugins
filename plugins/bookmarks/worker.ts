// The Bookmarks plugin's worker facet: what an agent reads of a post in a message. The post itself travels in the
// mention, so nothing is looked up; only its pictures are fetched, from X's own media hosts.

import type { ImageContent } from "@earendil-works/pi-ai";
import { type Ctx, defineFacet } from "@earendil-works/pi-roam/v1";
import { mentionExpander } from "@earendil-works/pi-roam/v1/worker/mentions";
import { PICTURES_MAX, PictureMention, PostMention } from "./contract.ts";
import { photoIn, picturesOf, wordsForAgent } from "./post.ts";
import { mediaAt } from "./x-hosts.ts";

/** Short of the send's own deadline of 10 s, which all its mentions share. */
const PICTURE_MS = 6_000;

const PICTURES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

export default defineFacet((_host, self) => {
	mentionExpander(self, PostMention, {
		ids: ({ post }) => [["post", post.url]],
		available: () => ({ kind: "readable" }),
		expand: async ({ post }, _at, budget, ctx) => {
			const pictures = picturesOf(post);
			const [first] = pictures;
			const image = first === undefined || budget.images < 1 ? undefined : await pictureAt(first.image, ctx);
			const shown = image === undefined ? 0 : Math.min(pictures.length, PICTURES_MAX);
			return {
				kind: "expanded",
				attributes: [["author", `@${post.author.username}`]],
				content: [{ type: "text", text: wordsForAgent(post, shown) }, ...(image === undefined ? [] : [image])],
			};
		},
	});
	mentionExpander(self, PictureMention, {
		ids: ({ post, picture }) => [
			["post", post],
			["picture", picture.image],
		],
		available: () => ({ kind: "readable" }),
		expand: async ({ picture }, _at, budget, ctx) => {
			const image = budget.images < 1 ? undefined : await pictureAt(picture.image, ctx);
			if (image === undefined)
				return { kind: "failed", reason: `the picture at ${picture.image} could not be fetched` };
			const alt = picture.alt === undefined ? [] : [{ type: "text" as const, text: `Described as: ${picture.alt}` }];
			return { kind: "expanded", attributes: [], content: [...alt, image] };
		},
	});
});

async function pictureAt(address: string, ctx: Ctx): Promise<ImageContent | undefined> {
	const at = mediaAt(photoIn("large", address));
	if (at === undefined) return undefined;
	const limit = AbortSignal.timeout(PICTURE_MS);
	try {
		const response = await fetch(at, {
			redirect: "error",
			signal: ctx.abortSignal === undefined ? limit : AbortSignal.any([limit, ctx.abortSignal]),
		});
		const mimeType = response.headers.get("content-type")?.split(";")[0] ?? "";
		if (!response.ok || !PICTURES.has(mimeType)) return undefined;
		return { type: "image", data: Buffer.from(await response.arrayBuffer()).toString("base64"), mimeType };
	} catch {
		return undefined;
	}
}
