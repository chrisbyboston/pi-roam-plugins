// The app's tile on Home.

import { homePath, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { HomeTileProps, PixelGlyph } from "@earendil-works/pi-roam/v1/web/home";
import { useLayoutEffect } from "react";
import { TodosApp } from "./contract.ts";
import { messages } from "./messages.ts";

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
	useLayoutEffect(() => {
		onTile({ title, glyph: CHECK, path: homePath([], TodosApp) });
	}, [onTile, title]);
	return null;
}
