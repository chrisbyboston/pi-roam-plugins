import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractTermsFromNames, mergeContextTerms, parseTermsParam } from "../context-terms.ts";

describe("context-terms", () => {
	it("extracts project and technical tokens while dropping stop words and suffixes", () => {
		const terms = extractTermsFromNames([
			"pi-roam-plugins (handoff 2)",
			"AVAudioEngine teardown fix",
			"Global",
			"Kestrel",
		]);
		assert.ok(terms.includes("pi-roam-plugins"));
		assert.ok(terms.includes("AVAudioEngine"));
		assert.ok(terms.includes("teardown"));
		assert.ok(terms.includes("Kestrel"));
		assert.ok(!terms.includes("Global"));
		assert.ok(!terms.includes("fix"));
	});

	it("deduplicates case-insensitively and enforces limit", () => {
		const merged = mergeContextTerms([["pi-mono", "Kestrel"], ["PI-MONO", "Marlowe", "Tarrant"]], 3);
		assert.deepEqual(merged, ["pi-mono", "Kestrel", "Marlowe"]);
	});

	it("parses JSON arrays and comma-separated query params safely", () => {
		assert.deepEqual(parseTermsParam('["Kubernetes","kubectl"]'), ["Kubernetes", "kubectl"]);
		assert.deepEqual(parseTermsParam("GraphQL, StatefulSet"), ["GraphQL", "StatefulSet"]);
		assert.deepEqual(parseTermsParam(null), []);
		assert.deepEqual(parseTermsParam("[broken"), []);
	});
});
