// The words names give, and what a person types into the service's settings.

import assert from "node:assert/strict";
import { test } from "node:test";
import { addressOf, earlierSettings, languageOf, MAX_WORDS, wordsOf } from "../checked.ts";
import { extractTermsFromNames, MAX_CONTEXT_TERMS } from "../context-terms.ts";

test("names give their technical words, without the everyday ones and a handoff's number", () => {
	const terms = extractTermsFromNames([
		"pi-roam-plugins (handoff 2)",
		"AVAudioEngine teardown fix",
		"Global",
		"Kestrel",
	]);
	for (const term of ["pi-roam-plugins", "AVAudioEngine", "teardown", "Kestrel"])
		assert.ok(terms.includes(term), term);
	for (const word of ["Global", "fix"]) assert.ok(!terms.includes(word), word);
	assert.equal(new Set(terms.map((term) => term.toLowerCase())).size, terms.length);
	assert.ok(extractTermsFromNames(Array.from({ length: 99 }, (_, n) => `project-${n}`)).length <= MAX_CONTEXT_TERMS);
});

test("an address is a plain web address, in one spelling", () => {
	assert.equal(addressOf(" https://Speech.Example.com/ "), "https://speech.example.com");
	assert.equal(addressOf("http://10.0.0.7:8793/stt/"), "http://10.0.0.7:8793/stt");
	for (const typed of [
		"",
		"speech.example.com",
		"ftp://a.example",
		"https://me:pw@a.example",
		"https://a.example?k=1",
	])
		assert.equal(addressOf(typed), undefined, typed);
});

test("a language is a code", () => {
	assert.equal(languageOf(" pt-br "), "pt-BR");
	for (const typed of ["", "en_US!", "a"]) assert.equal(languageOf(typed), undefined, typed);
});

test("words are kept once each, whatever their case, and only as many as the service takes", () => {
	assert.deepEqual(wordsOf("Kestrel, pi-mono,\n Pi  Roam,, KESTREL"), ["Kestrel", "pi-mono", "Pi Roam"]);
	assert.deepEqual(wordsOf(" "), []);
	const many = Array.from({ length: MAX_WORDS }, (_, n) => `w${n}`);
	assert.equal(wordsOf(many.join(","))?.length, MAX_WORDS);
	assert.equal(wordsOf([...many, "more"].join(",")), undefined);
	assert.equal(wordsOf("x".repeat(65)), undefined);
});

test("0.1's file is read whole or not at all", () => {
	const file = { url: "http://10.0.0.7:8793/", token: " secret ", engine: "qwen3-asr", language: "de", clean: true };
	assert.deepEqual(earlierSettings(JSON.stringify({ ...file, terms: ["Kestrel", 3] })), {
		address: "http://10.0.0.7:8793",
		token: "secret",
		language: "de",
		words: ["Kestrel"],
	});
	assert.equal(earlierSettings(JSON.stringify({ url: file.url, token: "t" }))?.language, "en");
	for (const other of ["", "{", "null", "[]", JSON.stringify({ url: file.url }), JSON.stringify({ token: "t" })])
		assert.equal(earlierSettings(other), undefined, other);
});
