// Hides the dedicated `LearnLibrary` container workspace row from Coding's sidebar rail so Learn
// and Coding stay cleanly separated — O(1), watching only Root's children instead of every session.
// Uses a CSP-safe data attribute (`data-learn-hidden="true"`) paired with a rule in `learn.module.css`.

import { type ChildRow, PI_WORKSPACE } from "@earendil-works/pi-roam/v1";
import { useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useMemo } from "react";
import { LearnLibrary } from "./contract.ts";

const PI_READ = ["children"] as const;

function isLibrary(row: ChildRow): boolean {
	return row.kind === LearnLibrary.name;
}

function applyHidden(hiddenIds: ReadonlySet<string>): void {
	const rails = document.querySelectorAll("[data-coding-rail]");
	for (const rail of rails) {
		const items = rail.querySelectorAll<HTMLElement>("[data-coding-item]");
		for (const item of items) {
			const id = item.getAttribute("data-coding-item");
			if (id !== null && hiddenIds.has(id)) {
				item.setAttribute("data-learn-hidden", "true");
			} else if (item.hasAttribute("data-learn-hidden")) {
				item.removeAttribute("data-learn-hidden");
			}
		}
	}
}

export function CodingRailFilter() {
	const pi = useWorkspace(PI_WORKSPACE, PI_READ);

	const hiddenIds = useMemo<ReadonlySet<string>>(() => {
		const set = new Set<string>();
		if (pi.kind !== "ready") return set;
		for (const row of pi.held.data.children.rows) {
			if (isLibrary(row)) set.add(row.workspace);
		}
		return set;
	}, [pi]);

	useEffect(() => {
		const observer = new MutationObserver(() => {
			if (hiddenIds.size > 0) applyHidden(hiddenIds);
		});
		const rails = document.querySelectorAll("[data-coding-rail]");
		for (const rail of rails) {
			observer.observe(rail, { childList: true, subtree: true });
		}
		applyHidden(hiddenIds);
		return () => {
			observer.disconnect();
			for (const el of document.querySelectorAll("[data-learn-hidden]")) {
				el.removeAttribute("data-learn-hidden");
			}
		};
	}, [hiddenIds]);

	return null;
}
