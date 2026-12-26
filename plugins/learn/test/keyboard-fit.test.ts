import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fitAbove } from "../keyboard-fit.ts";

describe("fitAbove", () => {
	it("fits the visible area while a keyboard is up", () => {
		assert.deepEqual(fitAbove(652, 360.4, 0, 1), { height: 360, top: 0 });
		assert.deepEqual(fitAbove(652, 360, 290, 1), { height: 360, top: 290 });
	});
	it("does nothing with no keyboard, for a browser bar, or zoomed in", () => {
		assert.equal(fitAbove(652, 652, 0, 1), null);
		assert.equal(fitAbove(652, 592, 0, 1), null);
		assert.equal(fitAbove(652, 326, 40, 2), null);
	});
});
