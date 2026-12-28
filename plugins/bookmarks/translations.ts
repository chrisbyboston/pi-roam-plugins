// Posts in the reader's language as this Pi keeps them (`TranslationsStore`): each is translated once, when it is first
// seen, whoever looks at it.

import { createHash } from "node:crypto";
import {
	BACKGROUND_CONTEXT,
	bool,
	type Ctx,
	type FacetHost,
	json,
	method,
	type PiRoamPrincipal,
	str,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { TranslationAnswer, TranslationQuestion } from "./contract.ts";
import { bookmarksPlugin } from "./plugin.ts";
import type { InnerPost } from "./post.ts";
import { BookmarksStore } from "./store.ts";
import {
	answerOf,
	languageOf,
	mayBeForeign,
	partOf,
	piecesOf,
	questionOf,
	shownOf,
	Translation,
	translationOf,
} from "./translation.ts";
import { translator } from "./translator.ts";

/**
 * A translation of post `id` into `to`, `of` its `start` or the `whole` of it (`shownOf`); `words`: a mark of the words it
 * was made from. In `to` already: `same`, and nothing in it.
 */
const Translations = bookmarksPlugin.table("translations", {
	version: 1,
	columns: {
		id: str(),
		to: str(),
		of: str(),
		words: str(),
		same: bool(),
		translation: json(Translation, { version: 1 }),
	},
	key: ["id", "to", "of"],
});

export const TranslationsStore = bookmarksPlugin.local("translations", {
	version: 1,
	params: {},
	members: { translate: method(TranslationQuestion, TranslationAnswer) },
});

type Key = { readonly id: string; readonly to: string; readonly of: "start" | "whole" };

const SAME: TranslationAnswer = { kind: "same" };

export function serveTranslations(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(TranslationsStore, (_params, self) => {
		const table = self.table(Translations);
		const bookmarks = self.get(BookmarksStore, {});
		const runtime = self.registry(ServerRuntime);
		const ask = translator(self);
		const asked = new Map<string, Promise<TranslationAnswer>>();

		/** `post` in language `to`, from what is kept, else from a model. */
		const translated = async (key: Key, post: InnerPost, ctx: Ctx<PiRoamPrincipal>): Promise<TranslationAnswer> => {
			const pieces = piecesOf(post);
			// With its links: they are kept in the translation.
			const words = createHash("sha256")
				.update(JSON.stringify([pieces, post.text]))
				.digest("base64url");
			const kept = await table.get(key, ctx);
			if (kept?.words === words) return kept.same ? SAME : { kind: "translated", translation: kept.translation };
			const said = await ask(questionOf(pieces, key.to), (answer) => answerOf(answer, pieces, key.to), ctx);
			if (said.kind !== "said") return said;
			const { answer } = said;
			const same = answer.kind === "same";
			const translation = same ? { from: key.to, text: [] } : translationOf(post, answer.from, answer.pieces);
			await self.tx(async (tx) => tx.put(table, { ...key, words, same, translation }), ctx);
			return same ? SAME : { kind: "translated", translation };
		};

		return {
			translate: async ({ post: id, part, whole, to }, ctx) => {
				const holder = await bookmarks.post({ id }, ctx);
				const found = holder === null ? undefined : partOf(holder, part);
				if (found === undefined) return SAME;
				const said = languageOf(await bookmarks.language({ id: found.id }, ctx));
				const post = shownOf(found, whole);
				if (!mayBeForeign(piecesOf(post), said, to)) return SAME;
				// A short article is the same words in the feed and on its page.
				const key: Key = { id: post.id, to, of: whole && shownOf(found, false) !== found ? "whole" : "start" };
				// To its end, whoever asked leaves meanwhile, and once for all asking at the same time.
				const name = JSON.stringify([key, piecesOf(post), post.text]);
				let answer = asked.get(name);
				if (answer === undefined) {
					answer = runtime.value.host
						.root((own) => translated(key, post, own), BACKGROUND_CONTEXT)
						.finally(() => asked.delete(name));
					asked.set(name, answer);
				}
				return answer;
			},
		};
	});
}
