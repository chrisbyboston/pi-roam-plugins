// The Bookmarks app's piece of the address: nothing, one post (`~post/<id>`), or the X account (`~account`). A chat is no
// piece: its session is the address's own target.

import type { RouteShape } from "@earendil-works/pi-roam/v1/web";

export type AppRoute =
	| { readonly kind: "none" }
	| { readonly kind: "post"; readonly id: string }
	| { readonly kind: "account" };

export const appRoute: RouteShape<AppRoute> = {
	parse: (segments) => {
		const [head, id, ...more] = segments;
		if (head === undefined) return { value: { kind: "none" }, inner: [] };
		if (head === "~account" && id === undefined) return { value: { kind: "account" }, inner: [] };
		if (head === "~post" && id !== undefined && /^\d+$/.test(id) && more.length === 0)
			return { value: { kind: "post", id }, inner: [] };
		return undefined;
	},
	format: (value) => pieceOf(value),
};

export const pieceOf = (route: AppRoute): readonly string[] =>
	route.kind === "post" ? ["~post", route.id] : route.kind === "account" ? ["~account"] : [];
