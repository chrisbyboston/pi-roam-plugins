import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { moved, opened, type SideView } from "../side-views.ts";

const file = (path: string, pending = true): SideView => ({ kind: "part", part: "file", piece: [path], pending });
const steps: SideView = { kind: "part", part: "steps", piece: ["1"], pending: false };

describe("opened", () => {
	it("shows a file in the place of the one looked at before it", () => {
		assert.deepEqual(opened([file("a")], file("b"), true), [file("b")]);
	});
	it("keeps what is under it, for Back", () => {
		assert.deepEqual(opened([steps], file("a"), true), [steps, file("a")]);
		assert.deepEqual(opened([file("a")], steps, false), [file("a"), steps]);
	});
	it("shows a view once", () => {
		assert.deepEqual(opened([file("a", false), steps], file("a", false), true), [steps, file("a", false)]);
		const at2: SideView = { kind: "part", part: "steps", piece: ["2"], pending: false };
		assert.deepEqual(opened([steps], at2, false), [at2]);
		const thing: SideView = { kind: "thing", thing: "t" };
		assert.deepEqual(opened([thing, steps], thing, false), [steps, thing]);
	});
});

describe("moved", () => {
	it("moves the shown entry only", () => {
		assert.deepEqual(moved([steps, file("a")], ["b"]), [steps, file("b")]);
		assert.deepEqual(moved([], ["b"]), []);
	});
});
