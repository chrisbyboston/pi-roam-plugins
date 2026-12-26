// The size Learn takes above an on-screen keyboard (`above-keyboard.ts`), apart so it is tested without a page.

/** Shorter than the page by this much is a keyboard, not a browser's bar coming and going (about 60 px). */
const KEYBOARD_MIN = 150;

/** The app's height and offset for a visible area `visible` tall, `offset` down a page `page` tall; `null`: no keyboard. */
export function fitAbove(page: number, visible: number, offset: number, scale: number) {
	// Zoomed in, the visible area is small for another reason.
	if (scale > 1.01 || visible > page - KEYBOARD_MIN) return null;
	return { height: Math.round(visible), top: Math.max(0, Math.round(offset)) };
}
