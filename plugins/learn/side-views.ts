// The views opened beside a lesson, the last one shown (`learn-side.tsx`): pure, so its rules are tested without a page.

/** A side entry of a plugin (a file, the steps) at its piece of the address, or a thing by its id. */
export type SideView =
	| { readonly kind: "part"; readonly part: string; readonly piece: readonly string[]; readonly pending: boolean }
	| { readonly kind: "thing"; readonly thing: string };

export type SideViews = readonly SideView[];

/** Whether `a` and `b` are one view: a thing by its id, an entry by its name, and by its piece where it has a view `each`. */
function same(a: SideView, b: SideView, each: boolean): boolean {
	if (a.kind === "thing") return b.kind === "thing" && a.thing === b.thing;
	if (b.kind === "thing" || a.part !== b.part) return false;
	return !each || (a.piece.length === b.piece.length && a.piece.every((segment, at) => segment === b.piece[at]));
}

/** `views` with `view` shown: once only, and in the place of a pending one shown (the file looked at before it). */
export function opened(views: SideViews, view: SideView, each: boolean): SideViews {
	const others = views.filter((other) => !same(other, view, each));
	const last = others.at(-1);
	const previews = view.kind === "part" && view.pending && last?.kind === "part" && last.pending;
	return [...(previews ? others.slice(0, -1) : others), view];
}

/** `views` with the shown entry moved to `piece` inside itself. */
export function moved(views: SideViews, piece: readonly string[]): SideViews {
	const last = views.at(-1);
	return last?.kind === "part" ? [...views.slice(0, -1), { ...last, piece }] : views;
}
