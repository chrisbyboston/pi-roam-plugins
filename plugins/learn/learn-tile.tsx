// Home tile for Learn (`HomeParts` `slot: "tile"`): places Learn directly beside Coding on Home.

import { useMessages } from "@earendil-works/pi-roam/v1/web";
import type { HomeTileProps, PixelGlyph } from "@earendil-works/pi-roam/v1/web/home";
import { useLayoutEffect } from "react";
import { messages } from "./messages.ts";
import { useStartPath } from "./own-place.ts";

/** Open-book icon on Home's 5-row pixel grid. */
const BOOK_GLYPH: PixelGlyph = {
	columns: 7,
	cells: [
		[0, 1, "blue"],
		[0, 2, "blue"],
		[0, 4, "coral"],
		[0, 5, "coral"],
		[1, 0, "blue"],
		[1, 3, "yellow"],
		[1, 6, "coral"],
		[2, 0, "blue"],
		[2, 3, "yellow"],
		[2, 6, "coral"],
		[3, 0, "cyan"],
		[3, 3, "yellow"],
		[3, 6, "yellow"],
		[4, 1, "cyan"],
		[4, 2, "cyan"],
		[4, 3, "yellow"],
		[4, 4, "yellow"],
		[4, 5, "yellow"],
	],
};

/** Tells Home to show the Learn tile in the slot beside Coding. */
export function LearnHomeTile({ onTile }: HomeTileProps) {
	const { t } = useMessages(messages);
	const title = t("app");
	const path = useStartPath();
	useLayoutEffect(() => {
		onTile({ title, glyph: BOOK_GLYPH, path });
	}, [onTile, title, path]);
	return null;
}
