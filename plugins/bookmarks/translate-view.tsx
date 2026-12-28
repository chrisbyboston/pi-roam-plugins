// A post in the reader's language, as X shows it: translated by itself once it comes near the screen, with its original
// a press away.

import { useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { HeldAccount } from "./account.ts";
import type { TranslationAnswer, TranslationQuestion } from "./contract.ts";
import { messages } from "./messages.ts";
import type { InnerPost } from "./post.ts";
import styles from "./post-view.module.css";
import { languageName, type Part, shownOf, translated } from "./translation.ts";

type Ask = (question: TranslationQuestion) => Promise<TranslationAnswer>;
const Asker = createContext<Ask | undefined>(undefined);

/** Most answers come at once (nothing to translate, or translated before): only a longer wait is worth saying. */
const QUIET_MS = 400;

export function Translations({
	read,
	children,
}: {
	readonly read: HeldAccount["can"]["read"];
	readonly children: ReactNode;
}) {
	const { overlap } = useAction(read);
	const ask = useMemo<Ask | undefined>(() => {
		if (!read) return undefined;
		return async (question) => {
			const answer = await overlap((ctx) => read.translate(question, ctx));
			return answer.kind === "done" ? answer.value : { kind: "failed" };
		};
	}, [read, overlap]);
	return <Asker value={ask}>{children}</Asker>;
}

type Stage = { readonly kind: "waiting" | "asking" | "slow" } | TranslationAnswer;

/**
 * `part` of bookmark `of`, which is `post`, drawn by `children` in the reader's language, and above it where that comes
 * from.
 */
export function InMyLanguage<P extends InnerPost>({
	post,
	of,
	part,
	whole,
	children,
}: {
	readonly post: P;
	readonly of: string;
	readonly part: Part;
	readonly whole: boolean;
	readonly children: (post: P) => ReactNode;
}) {
	const { t, locale } = useMessages(messages);
	const ask = useContext(Asker);
	const to = locale ?? navigator.language;
	const [stage, setStage] = useState<Stage>({ kind: "waiting" });
	const [original, setOriginal] = useState(false);
	const place = useRef<HTMLDivElement>(null);
	/** The one question whose answer still counts. */
	const latest = useRef(0);

	const translate = useCallback(async () => {
		if (ask === undefined) return;
		latest.current += 1;
		const mine = latest.current;
		const show = (next: Stage) => {
			if (latest.current === mine) setStage(next);
		};
		show({ kind: "asking" });
		const slow = setTimeout(() => show({ kind: "slow" }), QUIET_MS);
		const answer = await ask({ post: of, part, whole, to });
		clearTimeout(slow);
		show(answer);
	}, [ask, of, part, whole, to]);

	useEffect(() => {
		const element = place.current;
		if (element === null) return;
		const near = new IntersectionObserver(
			([entry]) => {
				if (entry?.isIntersecting !== true) return;
				near.disconnect();
				void translate();
			},
			{ root: element.closest("[data-bookmarks-feed]"), rootMargin: "800px" },
		);
		near.observe(element);
		return () => {
			near.disconnect();
			latest.current += 1;
		};
	}, [translate]);

	const found = stage.kind === "translated" ? stage.translation : undefined;
	const language = found && languageName(found.from, to);
	return (
		<div data-translation={stage.kind} ref={place}>
			{found === undefined ? null : (
				<Line action={t(original ? "showTranslation" : "showOriginal")} onAction={() => setOriginal(!original)}>
					{language === undefined ? t("translated") : t("translatedFrom", language)}
				</Line>
			)}
			{stage.kind === "slow" ? <Line>{t("translating")}</Line> : null}
			{stage.kind === "noModel" ? <Line>{t("noTranslator")}</Line> : null}
			{stage.kind === "failed" ? (
				<Line action={t("tryAgain")} onAction={() => void translate()}>
					{t("cantTranslate")}
				</Line>
			) : null}
			{children(found === undefined || original ? post : translated(shownOf(post, whole), found))}
		</div>
	);
}

function Line({
	children,
	action,
	onAction,
}: {
	readonly children: ReactNode;
	readonly action?: string;
	readonly onAction?: () => void;
}) {
	return (
		<div className={styles.translation}>
			{children}
			{action === undefined ? null : (
				<>
					{" · "}
					<button onClick={onAction} type="button">
						{action}
					</button>
				</>
			)}
		</div>
	);
}
