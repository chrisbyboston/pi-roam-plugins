// A post drawn as X draws it: in the feed, on its own page (`whole`), and, smaller, inside another post. Everything it
// loads comes through this Pi (`MEDIA_PATH`).

import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { memo, type ReactNode, useEffect, useRef } from "react";
import { MEDIA_PATH } from "./contract.ts";
import { messages } from "./messages.ts";
import { type Author, type InnerPost, lengthOf, type Media, type Post, photoIn, plainText } from "./post.ts";
import styles from "./post-view.module.css";
import { longTime, shortCount, shortTime } from "./x-format.ts";
import { BadgeIcon, BookmarkedIcon, LikesIcon, RepliesIcon, RepostsIcon, ViewsIcon } from "./x-icons.tsx";

/** Where this Pi serves the picture or video at `address`. */
export const mediaSrc = (address: string): string => `${MEDIA_PATH}?of=${encodeURIComponent(address)}`;

/** A post in the feed: the whole of it a link to `href`; `foot` stands at the end of its counts. */
export const PostView = memo(function PostView({
	post,
	href,
	shown,
	foot,
}: {
	readonly post: Post;
	readonly href: string;
	readonly shown: boolean;
	readonly foot?: ReactNode;
}) {
	const { t } = useMessages(messages);
	const { author } = post;
	return (
		<article className={styles.post} data-bookmark={post.id} data-shown={shown ? "" : undefined}>
			{/* biome-ignore lint/a11y/useAnchorContent: aria-label names the stretched card link */}
			<a
				aria-current={shown ? "true" : undefined}
				aria-label={`${author.name}: ${plainText(post)}`}
				className={styles.cover}
				href={href}
				title={t("newChat")}
			/>
			<Avatar author={author} />
			<div className={styles.body}>
				<Byline post={post} />
				<Content post={post} />
				<div className={styles.counts}>
					<Count icon={<RepliesIcon />} label={t("replies")} value={post.replies} />
					<Count icon={<RepostsIcon />} label={t("reposts")} value={post.reposts} />
					<Count icon={<LikesIcon />} label={t("likes")} value={post.likes} />
					<Count icon={<ViewsIcon />} label={t("views")} value={post.views} />
					<span className={styles.bookmarked}>
						<BookmarkedIcon />
					</span>
					{foot}
				</div>
			</div>
		</article>
	);
});

/** A post on its own page: larger, its time and counts in full. */
export function WholePost({ post }: { readonly post: Post }) {
	const { t, locale } = useMessages(messages);
	return (
		<article className={styles.whole} data-whole-post={post.id}>
			{post.answers === undefined ? null : <Inner post={post.answers} />}
			<header className={styles.wholeHead}>
				<Avatar author={post.author} />
				<div className={styles.stacked}>
					<Name author={post.author} />
					<Handle author={post.author} />
				</div>
			</header>
			<Content post={post} whole />
			<a className={styles.wholeTime} href={post.url} rel="noreferrer" target="_blank" title={t("openOnX")}>
				{longTime(post.at, locale)}
			</a>
			<div className={styles.wholeCounts}>
				<Figure label={t("reposts")} value={post.reposts} />
				<Figure label={t("likes")} value={post.likes} />
				<Figure label={t("bookmarked")} value={post.bookmarks} />
				<Figure label={t("replies")} value={post.replies} />
				<Figure label={t("views")} value={post.views} />
			</div>
		</article>
	);
}

/** Everything below the byline. */
function Content({ post, whole = false }: { readonly post: Post; readonly whole?: boolean }) {
	const { t } = useMessages(messages);
	return (
		<>
			{post.replyingTo === undefined ? null : (
				<div className={styles.replying}>
					{t("replyingTo")}{" "}
					<a href={`https://x.com/${post.replyingTo}`} rel="noreferrer" target="_blank">
						@{post.replyingTo}
					</a>
				</div>
			)}
			<Text className={whole ? styles.wholeText : styles.text} post={post} />
			<Attached post={post} whole={whole} />
			{post.quoted === undefined ? null : <Inner post={post.quoted} />}
			{post.quotedGone === undefined ? null : <div className={styles.gone}>{t("quotedGone")}</div>}
		</>
	);
}

/** A post inside another. */
function Inner({ post }: { readonly post: InnerPost }) {
	return (
		<div className={styles.inner} data-inner-post={post.id}>
			<div className={styles.innerHead}>
				<Avatar author={post.author} small />
				<Byline post={post} />
			</div>
			<Text className={styles.text} post={post} />
			<Attached post={post} whole={false} />
		</div>
	);
}

function Text({ post, className }: { readonly post: InnerPost; readonly className: string | undefined }) {
	if (post.text.length === 0) return null;
	return (
		<div className={className} dir="auto">
			{post.text.map((run, at) =>
				run.href === undefined ? (
					run.text
				) : (
					// biome-ignore lint/suspicious/noArrayIndexKey: a post's runs never move
					<a href={run.href} key={at} rel="noreferrer" target="_blank">
						{run.text}
					</a>
				),
			)}
		</div>
	);
}

/** What stands under a post's text: its article, poll, pictures and card. */
function Attached({ post, whole }: { readonly post: InnerPost; readonly whole: boolean }) {
	const { t, locale } = useMessages(messages);
	const { article, poll, card, media } = post;
	const votes = poll?.options.reduce((sum, option) => sum + option.votes, 0) ?? 0;
	return (
		<>
			{article === undefined ? null : (
				<a className={styles.card} href={post.url} rel="noreferrer" target="_blank">
					{article.image === undefined ? null : <img alt="" loading="lazy" src={mediaSrc(photoIn("medium", article.image))} />}
					<span className={styles.cardWords}>
						<b>{article.title}</b>
						<span className={whole ? styles.articleText : styles.cardText}>{article.text}</span>
					</span>
				</a>
			)}
			{poll === undefined ? null : (
				<div className={styles.poll}>
					{poll.options.map((option) => {
						const share = votes === 0 ? 0 : Math.round((option.votes / votes) * 100);
						return (
							<div className={styles.option} key={option.label}>
								<meter max={100} value={share} />
								<span>{option.label}</span>
								<span>{share}%</span>
							</div>
						);
					})}
					<div className={styles.quiet}>
						{t("votes", votes.toLocaleString(locale))}
						{poll.closed ? ` · ${t("pollClosed")}` : ""}
					</div>
				</div>
			)}
			{media.length === 0 ? null : (
				<div className={styles.media} data-count={Math.min(media.length, 4)}>
					{media.slice(0, 4).map((one) => (
						<Picture alone={media.length === 1} key={one.image + (one.video ?? "")} media={one} />
					))}
				</div>
			)}
			{card === undefined ? null : (
				<a className={styles.card} href={card.url} rel="noreferrer" target="_blank">
					{card.image === undefined ? null : <img alt="" loading="lazy" src={mediaSrc(card.image)} />}
					<span className={styles.cardWords}>
						<span className={styles.quiet}>{card.site}</span>
						<b>{card.title}</b>
						<span className={styles.cardText}>{card.description}</span>
					</span>
				</a>
			)}
		</>
	);
}

function Picture({ media, alone }: { readonly media: Media; readonly alone: boolean }) {
	const { t } = useMessages(messages);
	const { kind, image, video, width, height, alt, seconds } = media;
	// The place is held before the picture comes, so the feed never jumps. Alone, a tall one is cut at 3 by 4, as on X.
	const shape = alone && width > 0 && height > 0 ? { aspectRatio: String(Math.max(width / height, 0.75)) } : undefined;
	const poster = image === "" ? undefined : mediaSrc(photoIn("medium", image));
	if (video !== undefined && kind === "gif") return <Gif alt={alt} poster={poster} shape={shape} src={mediaSrc(video)} />;
	if (video !== undefined)
		return (
			<div className={styles.film} style={shape}>
				{/* biome-ignore lint/a11y/useMediaCaption: X gives no captions */}
				<video
					aria-label={alt ?? `${t("play")}${seconds === undefined ? "" : `, ${lengthOf(seconds)}`}`}
					controls
					data-video=""
					playsInline
					poster={poster}
					preload="none"
					src={mediaSrc(video)}
				/>
			</div>
		);
	return <img alt={alt ?? t("photo")} loading="lazy" src={mediaSrc(photoIn(alone ? "medium" : "small", image))} style={shape} />;
}

/** A GIF, which X serves as a silent video: it plays while it is seen, unless the reader wants no motion. */
function Gif({
	src,
	poster,
	alt,
	shape,
}: {
	readonly src: string;
	readonly poster: string | undefined;
	readonly alt: string | undefined;
	readonly shape: { readonly aspectRatio: string } | undefined;
}) {
	const video = useRef<HTMLVideoElement>(null);
	useEffect(() => {
		const element = video.current;
		if (element === null || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
		const seen = new IntersectionObserver((entries) => {
			// A play cut short by a scroll rejects: nothing to do about it.
			if (entries.some((entry) => entry.isIntersecting)) element.play().catch(() => undefined);
			else element.pause();
		});
		seen.observe(element);
		return () => seen.disconnect();
	}, []);
	return <video aria-label={alt ?? "GIF"} loop muted playsInline poster={poster} preload="none" ref={video} src={src} style={shape} />;
}

function Avatar({ author, small = false }: { readonly author: Author; readonly small?: boolean }) {
	const className = small ? styles.avatarSmall : styles.avatar;
	return author.avatar === "" ? (
		<span className={className} />
	) : (
		<img alt="" className={className} loading="lazy" src={mediaSrc(author.avatar)} />
	);
}

function Byline({ post }: { readonly post: InnerPost }) {
	const { t, locale } = useMessages(messages);
	return (
		<div className={styles.byline}>
			<Name author={post.author} />
			<Handle author={post.author} />
			<span className={styles.quiet}>·</span>
			<a className={styles.time} href={post.url} rel="noreferrer" target="_blank" title={`${t("openOnX")}: ${longTime(post.at, locale)}`}>
				{shortTime(post.at, Date.now(), locale)}
			</a>
		</div>
	);
}

function Name({ author }: { readonly author: Author }) {
	const { t } = useMessages(messages);
	return (
		<span className={styles.name}>
			<bdi>{author.name}</bdi>
			{author.badge === "none" ? null : (
				<span className={styles.badge} data-badge={author.badge}>
					<BadgeIcon label={t("verified")} />
				</span>
			)}
		</span>
	);
}

const Handle = ({ author }: { readonly author: Author }) => <span className={styles.handle}>@{author.username}</span>;

function Count({ icon, label, value }: { readonly icon: ReactNode; readonly label: string; readonly value: number }) {
	const { locale } = useMessages(messages);
	return (
		<span className={styles.count} title={`${value.toLocaleString(locale)} ${label}`}>
			{icon}
			{value === 0 ? "" : shortCount(value, locale)}
		</span>
	);
}

function Figure({ label, value }: { readonly label: string; readonly value: number }) {
	const { locale } = useMessages(messages);
	return value === 0 ? null : (
		<span>
			<b>{shortCount(value, locale)}</b> {label}
		</span>
	);
}
