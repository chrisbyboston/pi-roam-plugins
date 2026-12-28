// Keeps Learn above a phone's on-screen keyboard. iOS lays the keyboard over the page without resizing it: it pans the
// page to show a focused field, and the first key typed pans it back, leaving the message box behind the keyboard. So
// while one is up, the app is only as tall as what is visible, and nothing needs a pan.

import { type RefObject, useLayoutEffect } from "react";
import { fitAbove } from "./keyboard-fit.ts";

/** Fits the element of `app` above the keyboard while one is up. */
export function useAboveKeyboard(app: RefObject<HTMLElement | null>): void {
	useLayoutEffect(() => {
		const viewport = window.visualViewport;
		// Older web views lack it: undefined, not the DOM types' null.
		if (!viewport) return;
		const fit = () => {
			const element = app.current;
			if (element === null) return;
			const fits = fitAbove(
				document.documentElement.clientHeight,
				viewport.height,
				viewport.offsetTop,
				viewport.scale,
			);
			element.style.blockSize = fits === null ? "" : `${fits.height}px`;
			element.style.transform = fits === null || fits.top === 0 ? "" : `translateY(${fits.top}px)`;
			if (fits !== null && window.scrollY > 0) window.scrollTo(0, 0);
		};
		fit();
		viewport.addEventListener("resize", fit);
		viewport.addEventListener("scroll", fit);
		return () => {
			viewport.removeEventListener("resize", fit);
			viewport.removeEventListener("scroll", fit);
		};
	}, [app]);
}
