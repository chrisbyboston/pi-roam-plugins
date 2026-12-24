import assert from "node:assert/strict";
import { test } from "node:test";
import { baseNameOf, nextForkName } from "../naming.ts";

test("baseNameOf strips positive integer iterator suffix", () => {
	assert.equal(baseNameOf("Fix login"), "Fix login");
	assert.equal(baseNameOf("Fix login (1)"), "Fix login");
	assert.equal(baseNameOf("Fix login (12)"), "Fix login");
	assert.equal(baseNameOf("Fix login (0)"), "Fix login (0)");
	assert.equal(baseNameOf("Fix login (draft)"), "Fix login (draft)");
});

test("nextForkName appends (1) and increments past existing siblings", () => {
	assert.equal(nextForkName("Fix login", ["Fix login"]), "Fix login (1)");
	assert.equal(nextForkName("Fix login", ["Fix login", "Fix login (1)"]), "Fix login (2)");
	assert.equal(nextForkName("Fix login (1)", ["Fix login", "Fix login (1)"]), "Fix login (2)");
	assert.equal(nextForkName("Fix login", ["Fix login", "Fix login (1)", "Fix login (3)"]), "Fix login (2)");
	assert.equal(nextForkName("   ", []), "Chat (1)");
});
