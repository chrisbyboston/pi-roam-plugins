// Pi Roam 1.11 takes only the first HomeParts tile next to Coding. Leave that slot to Learn or
// onboarding and mount an additional button in the same grid, only while Home is showing.

import { HomeApp } from "@earendil-works/pi-roam/v1/home";
import { createPortal, homePath, navigate, useMessages, usePageView } from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect, useState } from "react";
import { useBookmarkRead } from "./account.ts";
import { BookmarksApp } from "./contract.ts";
import styles from "./home-tile.module.css";
import { messages } from "./messages.ts";

export function BookmarksHomeTile() {
	const page = usePageView();
	return page.kind === "app" && page.app.id === HomeApp ? <HomeAccess /> : null;
}

function HomeAccess() {
	return useBookmarkRead() ? <Tile /> : null;
}

function Tile() {
	const { t } = useMessages(messages);
	const [host, setHost] = useState<HTMLElement | null>(null);
	useLayoutEffect(() => {
		// Home can mount its tiles after the provider list resolves, or replace them on a live apply.
		let target: HTMLElement | null = null;
		const find = () => {
			if (target?.isConnected) return;
			// On first run the provider connection runs through the second row. Follow the setup instead.
			const map = document.querySelector<HTMLElement>("[data-home-app] [data-map]");
			target = map?.querySelector("[data-map-wires]")
				? map
				: (map?.querySelector('[data-app-tile="coding"]')?.parentElement ?? null);
			setHost(target);
		};
		find();
		const observer = new MutationObserver(find);
		observer.observe(document.body, { childList: true, subtree: true });
		return () => observer.disconnect();
	}, []);
	if (!host) return null;
	return createPortal(
		<button
			className={styles.tile}
			data-bookmarks-tile=""
			onClick={() => navigate(homePath([], BookmarksApp))}
			type="button"
		>
			<svg aria-hidden="true" viewBox="0 0 39 39">
				<path fill="var(--semantic-color-logo-symbol-1)" d="M0 0h7v7H0z M8 0h7v7H8z M16 0h7v7h-7z M0 8h7v7H0z" />
				<path fill="var(--semantic-color-logo-symbol-4)" d="M0 16h7v7H0z M0 24h7v7H0z M0 32h7v7H0z M8 24h7v7H8z" />
				<path
					fill="var(--semantic-color-logo-symbol-2)"
					d="M24 0h7v7h-7z M32 0h7v7h-7z M32 8h7v7h-7z M32 16h7v7h-7z"
				/>
				<path
					fill="var(--semantic-color-logo-symbol-3)"
					d="M16 16h7v7h-7z M24 24h7v7h-7z M32 24h7v7h-7z M32 32h7v7h-7z"
				/>
			</svg>
			{t("app")}
		</button>,
		host,
	);
}
