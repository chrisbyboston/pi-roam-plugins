// A post's chip in a message, and what a press on a sent one shows: the post itself.

import { Mention } from "@earendil-works/elanor-react";
import { SheetFrame, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { ChipProps, LookProps } from "@earendil-works/pi-roam/v1/web/mentions";
import { useContext, useEffect } from "react";
import { useBookmarkRead } from "./account.ts";
import { ChipWatchContext } from "./chip-watch.ts";
import type { PostSubject } from "./contract.ts";
import { MediaUrls } from "./media-urls.tsx";
import { messages } from "./messages.ts";
import { plainText } from "./post.ts";
import { WholePost } from "./post-view.tsx";
import { Translations } from "./translate-view.tsx";

export function PostChip({ subject, label, WithTooltip }: ChipProps<PostSubject>) {
	const watch = useContext(ChipWatchContext);
	const { id } = subject.post;
	useEffect(() => watch?.add(id), [watch, id]);
	return (
		<WithTooltip render={<Mention />} tooltip={plainText(subject.post).slice(0, 200) || label}>
			@{label}
		</WithTooltip>
	);
}

export function PostLook({ subject, label, ended }: LookProps<PostSubject>) {
	const { t } = useMessages(messages);
	const read = useBookmarkRead();
	return (
		<SheetFrame onClose={() => ended("closed")} title={label === "" ? t("sessionName") : label}>
			<MediaUrls read={read}>
				<Translations read={read}>
					<WholePost post={subject.post} />
				</Translations>
			</MediaUrls>
		</SheetFrame>
	);
}
