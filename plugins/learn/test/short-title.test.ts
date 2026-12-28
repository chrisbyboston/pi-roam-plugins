import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { shortTitleFromText } from "../short-title.ts";

describe("shortTitleFromText", () => {
	it("strips conversational openers and trailing filler", () => {
		assert.equal(shortTitleFromText("Explain how a TCP 3-way handshake works", "New lesson"), "TCP 3-way handshake");
		assert.equal(
			shortTitleFromText("Can you teach me about Redis eviction policies?", "New lesson"),
			"Redis eviction policies",
		);
		assert.equal(shortTitleFromText("What is a B-tree?", "New lesson"), "B-tree");
		assert.equal(shortTitleFromText("How does DNS resolution work?", "New lesson"), "DNS resolution");
	});

	it("keeps long prompts short without cutting mid-word", () => {
		const title = shortTitleFromText(
			"I want to learn the underlying concepts behind what makes the abstractions in the Earendil pi repo good design.",
			"New lesson",
		);
		assert.ok(title.length <= 42, `expected <= 42 chars, got ${title.length}: ${title}`);
		assert.equal(title, "Underlying concepts behind what makes");
	});

	it("falls back for blank input", () => {
		assert.equal(shortTitleFromText("   ", "New lesson"), "New lesson");
	});
});
