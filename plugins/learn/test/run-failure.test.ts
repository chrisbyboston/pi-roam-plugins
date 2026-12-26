import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { failureOf, innermost, kindOf } from "../run-failure.ts";

// As Google sent it on December 25, 2026: JSON in JSON.
const SPENDING = JSON.stringify({
	error: {
		message: `${JSON.stringify({ error: { code: 429, message: "Your project is temporarily rate-limited to prevent exceeding its monthly spending cap. Please raise your project spend cap or wait before retrying.", status: "RESOURCE_EXHAUSTED" } }, null, 2)}\n`,
		code: 429,
		status: "",
	},
});
const view = (live: object) => ({ docs: { "pi.live": live } });

describe("failureOf", () => {
	it("tells a spending cap from a rate limit, though both answer 429", () => {
		const failure = failureOf(view({ runFailure: { reason: "model_error", detail: SPENDING } }));
		assert.equal(failure?.kind, "spending");
		assert.match(failure?.detail ?? "", /^Your project is temporarily rate-limited/);
		assert.equal(kindOf('429 {"error":{"message":"Rate limit reached"}}'), "busy");
	});

	it("says nothing while a run goes on, after a Stop, or with no failure", () => {
		const runFailure = { reason: "model_error", detail: "x" };
		assert.equal(failureOf(view({})), null);
		assert.equal(failureOf(view({ run: {}, runFailure })), null);
		assert.equal(failureOf(view({ runFailure: { reason: "aborted" } })), null);
	});

	it("claims to know nothing of a view it can't read, so the transcript's rows stay", () => {
		for (const odd of [undefined, null, 3, {}, { docs: {} }, view({ runFailure: {} })])
			assert.equal(failureOf(odd), undefined);
	});

	it("names the other causes", () => {
		assert.equal(failureOf(view({ runFailure: { reason: "no_model" } }))?.kind, "noModel");
		assert.equal(kindOf("401 Unauthorized"), "signIn");
		assert.equal(kindOf("503 Service Unavailable"), "provider");
		assert.equal(kindOf("prompt is too long"), "other");
	});
});

describe("innermost", () => {
	it("keeps plain and broken text, and cuts long text", () => {
		assert.equal(innermost("socket closed"), "socket closed");
		assert.equal(innermost('{"error": broken'), '{"error": broken');
		assert.equal(innermost("x".repeat(900)).length, 300);
	});
});
