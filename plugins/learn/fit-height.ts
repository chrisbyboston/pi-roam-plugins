// How tall an inline widget is drawn: as tall as its content, never a fixed box with a gap below or a scroll inside.
//
// A widget runs in a sandboxed frame of another origin, so the page can't measure it. The frame's bridge
// (`pi.html-widgets`) runs code its parent posts: `MEASURE` watches the content and posts its height back on a channel of
// Learn's own. That message shape is the widgets plugin's, not a public contract: if it changes, no height arrives and
// the embed keeps the fallback size (`learn.module.css`, `.inlineVisualBody`).

/** The widgets plugin's channel between a frame and its page. */
export const WIDGET_CHANNEL = "pi.html-widgets";
/** Learn's channel for a frame's content height. */
export const SIZE_CHANNEL = "chrisbyboston.learn.size";

/** Shorter than this is no content (a widget drawn wholly in fixed layers): the fallback size stays. */
export const MIN_HEIGHT = 60;
/** A stop for a widget that keeps growing; past it the frame scrolls by itself. */
export const MAX_HEIGHT = 6_000;
/** Changes closer together than this are one burst. */
const BURST_MS = 1_000;
/** Changes taken in one burst: content sized by its frame (`100vh` plus padding) would otherwise grow for ever. */
const BURST_MAX = 8;

/**
 * Run in the frame (the body of an async function). `html` and `body` lose heights tied to the frame, which would keep a
 * short widget as tall as its box. It never settles, so the bridge reports no answer to an ask the server never made.
 */
export const MEASURE = `
const style = document.createElement("style");
style.textContent = "html,body{height:auto!important;min-height:0!important}";
document.head.append(style);
const px = (value) => parseFloat(value) || 0;
let last = -1;
const measure = () => {
	const body = document.body;
	if (!body) return;
	let bottom = 0;
	for (const child of body.children) {
		const look = getComputedStyle(child);
		if (look.display === "none" || look.position === "fixed") continue;
		const box = child.getBoundingClientRect();
		if (box.height > 0) bottom = Math.max(bottom, box.bottom + scrollY + px(look.marginBottom));
	}
	const look = getComputedStyle(body);
	const content = bottom === 0 ? 0 : bottom + px(look.paddingBottom) + px(look.borderBottomWidth) + px(look.marginBottom);
	const root = document.documentElement;
	const overflow = bottom > 0 && root.scrollHeight > innerHeight + 1 ? root.scrollHeight : 0;
	const height = Math.ceil(Math.max(content, overflow));
	if (height === last) return;
	last = height;
	parent.postMessage({ channel: "${SIZE_CHANNEL}", height }, "*");
};
const observer = new ResizeObserver(measure);
observer.observe(document.body);
for (const child of document.body.children) observer.observe(child);
addEventListener("resize", measure);
measure();
await new Promise(() => {});
`;

/** A frame's height so far, and the burst of changes it is in. */
export type Fit = { readonly height: number | undefined; readonly changedAt: number; readonly burst: number };

export const UNFIT: Fit = { height: undefined, changedAt: Number.NEGATIVE_INFINITY, burst: 0 };

/** `fit` after the frame reported `reported` at `now` (ms): the same object where nothing changes. */
export function fitted(fit: Fit, reported: unknown, now: number): Fit {
	if (typeof reported !== "number" || !Number.isFinite(reported) || reported < MIN_HEIGHT) return fit;
	const height = Math.min(MAX_HEIGHT, Math.ceil(reported));
	if (height === fit.height) return fit;
	const burst = now - fit.changedAt < BURST_MS ? fit.burst + 1 : 1;
	// Refused, the burst goes on: only a quiet second ends it.
	return burst > BURST_MAX ? { ...fit, changedAt: now } : { height, changedAt: now, burst };
}
