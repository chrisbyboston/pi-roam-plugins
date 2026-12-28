// The right pane at a post: the post itself, the chats about it, and a message box that holds it already. The first
// message starts a chat in the Bookmarks place and opens it in this pane.

import {
	awaitWithContext,
	type Context,
	type SessionId,
	sessionOf,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { mentionPart } from "@earendil-works/pi-roam/v1/mentions";
import { type SendPart, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { useMessages, type useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { firstOffered, ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { FirstLogin, useNearestDefaults } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	AttachDrop,
	Composer,
	type ComposerHandle,
	type ComposerSegment,
	type HandOver,
	type SendHow,
	TranscriptColumn,
	TranscriptDock,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { HeldAccount } from "./account.ts";
import styles from "./bookmarks.module.css";
import { ChipWatchContext, chipWatch } from "./chip-watch.ts";
import { BookmarksLibrary, PICTURES_MAX, PictureMention, PostMention } from "./contract.ts";
import { messages } from "./messages.ts";
import { type Post, picturesOf } from "./post.ts";
import { WholePost } from "./post-view.tsx";

/** What makes a workspace in a place the reader may make them in. */
export type Make = Extract<ReturnType<typeof useWorkspace<readonly []>>, { kind: "ready" }>["held"]["can"]["make"];

export type Place = {
	/** Pi, where the place for chats is made if there is none yet. */
	readonly pi: WorkspaceId;
	readonly piMake: Make;
	readonly library: WorkspaceId | undefined;
	readonly libraryMake: Make;
};

export function NewChat({
	post,
	account,
	place,
	chats,
	onStarted,
}: {
	readonly post: Post;
	readonly account: HeldAccount;
	readonly place: Place;
	/** The chats about the post so far. */
	readonly chats: ReactNode;
	readonly onStarted: (session: SessionId) => void;
}) {
	const { t } = useMessages(messages);
	const at = place.library ?? place.pi;
	const composer = useRef<ComposerHandle>(null);
	const offered = useSessionModels(at, "new");
	const models = offered.kind === "ready" ? offered.rows : undefined;
	const nearest = useNearestDefaults(at);
	const defaults = nearest.kind === "ready" ? nearest.defaults : undefined;
	const [picked, setPicked] = useState<ModelChoice | null>();
	const [askedModel, setAskedModel] = useState(false);
	const model = picked === undefined ? (defaults?.model ?? firstOffered(models)) : picked;
	const location = defaults?.location;
	const watch = useMemo(chipWatch, []);
	const make = useWhenKnown(place.libraryMake);
	const mayStart = place.libraryMake !== undefined || (place.library === undefined && place.piMake !== undefined);

	// The post goes into the box once, as the box opens: a draft kept from before holds it already.
	useEffect(() => {
		const soon = requestAnimationFrame(() => {
			if (watch.chipsOf(post.id) === 0)
				composer.current?.insert(chipsOf(post, t("by", post.author.name), (at) => t("picture", at)));
		});
		return () => cancelAnimationFrame(soon);
	}, [post, watch, t]);

	const send = async (_parts: readonly SendPart[], _how: SendHow, context: Context, handOver?: HandOver) => {
		if (model == null) {
			setAskedModel(true);
			throw new Error(t("chooseModelFirst"));
		}
		if (!mayStart) throw new Error(t("cantStart"));
		if (place.library === undefined)
			await place.piMake?.makeWorkspace({ kind: BookmarksLibrary.name, name: t("app"), input: {} }, context);
		const { workspace } = await (await make(context)).makeWorkspace(
			{
				kind: SessionWorkspace.name,
				name: t("sessionName"),
				input: {
					model,
					...(defaults?.shared === false ? { shared: false } : {}),
					...(location === undefined ? {} : { location }),
					nameFromFirstMessage: true,
				},
			},
			context,
		);
		const session = sessionOf(workspace);
		await account.can.read?.noteChat({ session, post: post.id }, context);
		handOver?.(session);
		onStarted(session);
	};

	const footer = useMemo(
		() => <ModelPicker addProvidersAt={at} models={models} onChange={setPicked} value={model} variant="ghost" />,
		[at, models, model],
	);
	const where = useMemo(() => ({ workspace: at }), [at]);
	return (
		<ChipWatchContext.Provider value={watch}>
			<AttachDrop to={composer}>
				<div className={styles.newChat} data-bookmarks-new-chat={post.id}>
					<div className={styles.about}>
						<TranscriptColumn>
							<WholePost post={post} />
							{chats}
						</TranscriptColumn>
					</div>
					<TranscriptDock>
						{askedModel ? <FirstLogin workspace={at} /> : null}
						<Composer
							draft={`bookmarks/${post.id}`}
							footer={footer}
							location={
								location?.kind === "folder" ? location.location : location === undefined ? undefined : null
							}
							placeholder={t("placeholder")}
							ref={composer}
							send={send}
							where={where}
						/>
					</TranscriptDock>
				</div>
			</AttachDrop>
		</ChipWatchContext.Provider>
	);
}

/** The post as the message holds it: its chip, and one for each further picture. */
function chipsOf(post: Post, name: string, pictureName: (at: number) => string): readonly ComposerSegment[] {
	const more = picturesOf(post).slice(1, PICTURES_MAX);
	return [
		{ ...mentionPart(PostMention, { post }, name), id: crypto.randomUUID() },
		...more.map((picture, at) => ({
			...mentionPart(PictureMention, { post: post.url, picture }, pictureName(at + 2)),
			id: crypto.randomUUID(),
		})),
	];
}

/** Waits until a render knows `value`. */
function useWhenKnown<T>(value: T | undefined): (context: Context) => Promise<T> {
	const latest = useRef(value);
	const waiting = useRef(new Set<() => void>());
	useLayoutEffect(() => {
		latest.current = value;
		if (value !== undefined) for (const wake of waiting.current) wake();
	}, [value]);
	return useCallback(async (context: Context) => {
		while (latest.current === undefined) {
			const { promise, resolve } = Promise.withResolvers<void>();
			waiting.current.add(resolve);
			await awaitWithContext(promise, context).finally(() => waiting.current.delete(resolve));
		}
		return latest.current;
	}, []);
}
