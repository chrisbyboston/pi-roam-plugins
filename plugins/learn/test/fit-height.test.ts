import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type Fit, fitted, MAX_HEIGHT, UNFIT } from "../fit-height.ts";

describe("fitted", () => {
	it("takes a reported height, shorter or taller than before", () => {
		const first = fitted(UNFIT, 311.2, 0);
		assert.equal(first.height, 312);
		assert.equal(fitted(first, 1_250, 5_000).height, 1_250);
		assert.equal(fitted(first, 200, 5_000).height, 200);
	});

	it("keeps the fallback for no content or an untrusted value", () => {
		for (const bad of [0, 12, Number.NaN, Number.POSITIVE_INFINITY, "900", null, undefined, {}])
			assert.equal(fitted(UNFIT, bad, 0), UNFIT);
	});

	it("stops a widget sized by its own frame from growing for ever", () => {
		let fit: Fit = UNFIT;
		for (let i = 0; i < 200; i++) fit = fitted(fit, (fit.height ?? 400) + 32, i * 16);
		assert.ok(fit.height !== undefined && fit.height < 700, String(fit.height));
		// Later, a real change (an answer revealed) is taken again.
		assert.equal(fitted(fit, 900, 10_000).height, 900);
	});

	it("caps a very tall widget", () => assert.equal(fitted(UNFIT, 1e6, 0).height, MAX_HEIGHT));
});
