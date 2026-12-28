import assert from "node:assert/strict";
import { test } from "node:test";
import type { ComposeContext, RegistryConflict, RegistryTable } from "@earendil-works/pi-roam/v1";
import { composeAnswerActions } from "../compose.ts";

type Entry = { readonly id: string; readonly order: number; readonly label: string };

function makeTable(
	items: readonly { readonly plugin: string; readonly value: readonly Entry[] }[],
): RegistryTable<readonly Entry[]> {
	return items as unknown as RegistryTable<readonly Entry[]>;
}

function makeContext(): { ctx: ComposeContext; conflicts: RegistryConflict[] } {
	const conflicts: RegistryConflict[] = [];
	return {
		ctx: { report: (conflict: RegistryConflict) => conflicts.push(conflict) } as ComposeContext,
		conflicts,
	};
}

test("composeAnswerActions sorts by order, preserves plugin order on ties, and keeps first on duplicate id", () => {
	const { ctx, conflicts } = makeContext();
	const composed = composeAnswerActions(
		makeTable([
			{
				plugin: "plugin.b",
				value: [
					{ id: "handoff", order: 20, label: "H" },
					{ id: "dup", order: 10, label: "first" },
				],
			},
			{
				plugin: "plugin.a",
				value: [
					{ id: "fork", order: 10, label: "F" },
					{ id: "dup", order: 1, label: "second" },
				],
			},
			{ plugin: "plugin.c", value: [{ id: "early", order: 5, label: "E" }] },
		]),
		ctx,
	);

	assert.deepEqual(
		composed.map((e) => `${e.id}:${e.label}`),
		["early:E", "dup:first", "fork:F", "handoff:H"],
	);
	assert.equal(conflicts.length, 1);
	assert.deepEqual(conflicts[0]?.plugins, ["plugin.b", "plugin.a"]);
});
