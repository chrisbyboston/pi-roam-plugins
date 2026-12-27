// Whether a composer holds a post's chip: the chip itself says so (`PostChip`). A draft kept from an earlier visit has
// one already, and the composer tells nobody what is in it.

import { createContext } from "react";

export type ChipWatch = { chipsOf(post: string): number; add(post: string): () => void };

export function chipWatch(): ChipWatch {
	const chips = new Map<string, number>();
	const change = (post: string, by: number) => chips.set(post, (chips.get(post) ?? 0) + by);
	return {
		chipsOf: (post) => chips.get(post) ?? 0,
		add: (post) => {
			change(post, 1);
			return () => change(post, -1);
		},
	};
}

export const ChipWatchContext = createContext<ChipWatch | undefined>(undefined);
