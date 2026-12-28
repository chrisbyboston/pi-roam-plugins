// The apps a guest gets from Coding's sidebar, as they have no Home to open them from: those with a tile on Home.

import { Button } from "@earendil-works/elanor-react";
import { Apps, AppsIcon, navigate, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { type HomePart, HomeParts, type HomeTile } from "@earendil-works/pi-roam/v1/web/home";
import { useState } from "react";
import { useGuest } from "./guest.ts";

export function RailApps() {
	const parts = useRegistry(HomeParts);
	if (!useGuest() || parts === undefined) return null;
	return [...parts.values()].map(({ value }) => <RailApp key={value.part} part={value} />);
}

function RailApp({ part }: { readonly part: HomePart }) {
	const [tile, setTile] = useState<HomeTile | null>(null);
	const apps = useRegistry(Apps);
	const Way = part.component;
	const app = tile === null ? null : new URL(tile.path, location.origin).searchParams.get("app");
	const Icon = (app === null ? undefined : apps?.byId.get(app)?.value.icon) ?? AppsIcon;
	return (
		<>
			<Way onTile={setTile} />
			{tile === null ? null : (
				<Button
					data-guest-app={app ?? ""}
					hierarchy="tertiary"
					iconStart={<Icon />}
					onClick={() => navigate(tile.path)}
				>
					{tile.title}
				</Button>
			)}
		</>
	);
}
