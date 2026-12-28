// A token's end as GitHub's header tells it, for every second of this century and every offset.

import assert from "node:assert/strict";
import { test } from "node:test";
import { expiryOf } from "../github.ts";

const two = (value: number) => String(value).padStart(2, "0");

test("property: a header names the instant it was written from, in UTC or with an offset", () => {
	let seed = 42;
	const next = (below: number) => {
		seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
		return Math.floor((seed / 2_147_483_648) * below);
	};
	for (let run = 0; run < 2_000; run += 1) {
		const at = (946_684_800 + next(3_155_760_000)) * 1000;
		const offset = run % 2 === 0 ? 0 : (next(105) - 48) * 15;
		const local = new Date(at + offset * 60_000).toISOString();
		const sign = offset < 0 ? "-" : "+";
		const zone = `${sign}${two(Math.floor(Math.abs(offset) / 60))}${two(Math.abs(offset) % 60)}`;
		const header = `${local.slice(0, 10)} ${local.slice(11, 19)} ${run % 2 === 0 ? "UTC" : zone}`;
		assert.equal(expiryOf(header), at, header);
	}
});

test("no header, or one that is no date, is no end", () => {
	for (const header of [null, "", "never"]) assert.equal(expiryOf(header), null);
});
