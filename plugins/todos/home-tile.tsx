// The app's tile on Home.

import { useMessages } from "@earendil-works/pi-roam/v1/web";
import type { HomeTileProps, PixelGlyph } from "@earendil-works/pi-roam/v1/web/home";
import { useLayoutEffect } from "react";
import { messages } from "./messages.ts";
import { useStartPath } from "./own-place.ts";

/** A check mark on Home's pixel grid. */
const CHECK: PixelGlyph = {
	columns: 6,
	cells: [
		[0, 5, "coral"],
		[1, 4, "coral"],
		[1, 5, "yellow"],
		[2, 0, "blue"],
		[2, 3, "yellow"],
		[2, 4, "coral"],
		[3, 0, "cyan"],
		[3, 1, "blue"],
		[3, 2, "cyan"],
		[3, 3, "yellow"],
		[4, 1, "cyan"],
		[4, 2, "blue"],
	],
};

export function TodosTile({ onTile }: HomeTileProps) {
	const { t } = useMessages(messages);
	const title = t("app");
	const path = useStartPath();
	useLayoutEffect(() => {
		onTile({ title, glyph: CHECK, path });
	}, [onTile, title, path]);
	return null;
}
