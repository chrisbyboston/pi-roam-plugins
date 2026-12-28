// The caret for the sidequest a press just opened, or one that goes on where its draft was being written. Pi's composer
// takes the focus by itself only where nothing has it, and the buttons under an answer leave it in the chat's composer:
// what the person types next would go there.

import { type RefObject, useEffect } from "react";

let asked: string | undefined;
const listeners = new Set<() => void>();

/** Asks the tab showing `value` to take the focus, now or once it can. */
export function askFocus(value: string): void {
	asked = value;
	for (const listener of [...listeners]) listener();
}

/** Puts the caret at the end of the composer in `root`, the tab of `value`, when asked and `ready` to be written in. */
export function useAskedFocus(value: string, root: RefObject<HTMLElement | null>, ready: boolean): void {
	useEffect(() => {
		if (!ready) return;
		const take = () => {
			if (asked !== value) return;
			asked = undefined;
			// On a touch screen the focus would raise the keyboard unasked.
			if (matchMedia("(pointer: coarse)").matches) return;
			// After the layout moved the focus to the tab's body, which it does as the tab shows.
			requestAnimationFrame(() => requestAnimationFrame(() => focusEnd(root.current)));
		};
		take();
		listeners.add(take);
		return () => {
			listeners.delete(take);
		};
	}, [value, root, ready]);
}

function focusEnd(root: HTMLElement | null): void {
	const text = root?.querySelector<HTMLElement>("[data-composer] [role='textbox']");
	if (text === null || text === undefined) return;
	text.focus({ preventScroll: true });
	if (document.activeElement !== text) return;
	const selection = getSelection();
	selection?.selectAllChildren(text);
	selection?.collapseToEnd();
}
