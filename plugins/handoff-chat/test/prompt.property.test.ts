import assert from "node:assert/strict";
import { test } from "node:test";
import {
	baseNameForHandoff,
	buildHandoffPrompt,
	extractAssistantText,
	HANDOFF_CHECKPOINT_FORMAT,
	MAX_TITLE_LENGTH,
	nameFromPrompt,
	nextHandoffName,
	splitTitle,
	summaryThinkingLevelOf,
} from "../prompt.ts";

function mulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function randomInt(rng: () => number, min: number, max: number): number {
	return min + Math.floor(rng() * (max - min + 1));
}

function randomBase(rng: () => number): string {
	const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 -_";
	const len = randomInt(rng, 1, 22);
	let out = "";
	for (let i = 0; i < len; i += 1) out += alphabet[randomInt(rng, 0, alphabet.length - 1)];
	return out.trim() || "Chat";
}

test("baseNameForHandoff strips (handoff N) and (N) suffixes", () => {
	assert.equal(baseNameForHandoff("Auth work"), "Auth work");
	assert.equal(baseNameForHandoff("Auth work (1)"), "Auth work");
	assert.equal(baseNameForHandoff("Auth work (handoff 2)"), "Auth work");
	assert.equal(baseNameForHandoff("Auth work (handoff 0)"), "Auth work (handoff 0)");
	assert.equal(baseNameForHandoff("   "), "Chat");
});

test("property: nextHandoffName paired invariants (unique, smallest free N, bounded, idempotent base)", () => {
	const rng = mulberry32(0x1a4d_0ff5);
	for (let trial = 0; trial < 300; trial += 1) {
		const stripped = baseNameForHandoff(randomBase(rng));
		const suffixRoll = rng();
		const sourceName =
			suffixRoll < 0.35
				? stripped
				: suffixRoll < 0.7
					? `${stripped} (${randomInt(rng, 1, 10)})`
					: `${stripped} (handoff ${randomInt(rng, 1, 10)})`;

		const siblings: string[] = [];
		const count = randomInt(rng, 0, 20);
		for (let i = 0; i < count; i += 1) {
			if (rng() < 0.65) siblings.push(`${stripped} (handoff ${randomInt(rng, 1, 12)})`);
			else siblings.push(randomBase(rng));
		}

		const siblingSet = new Set(siblings);
		const maxLength = randomInt(rng, 24, 200);
		const result = nextHandoffName(sourceName, siblings, maxLength);

		assert.ok(result.length <= maxLength, `length ${result.length} > ${maxLength}`);
		const match = / \(handoff (\d+)\)$/.exec(result);
		assert.ok(match !== null, `missing (handoff N) suffix on ${JSON.stringify(result)}`);
		const n = Number(match[1]);
		assert.ok(Number.isSafeInteger(n) && n >= 1);

		if (stripped.length + ` (handoff ${n})`.length <= maxLength) {
			assert.equal(siblingSet.has(result), false);
			for (let k = 1; k < n; k += 1) {
				assert.equal(siblingSet.has(`${stripped} (handoff ${k})`), true);
			}
			assert.equal(baseNameForHandoff(result), stripped);
		}
	}
});

test("buildHandoffPrompt includes checkpoint format and adds keep/drop intent block only when non-blank", () => {
	const withoutIntent = buildHandoffPrompt("[User]: hi", "   ");
	assert.ok(withoutIntent.includes("<conversation>\n[User]: hi\n</conversation>"));
	assert.ok(withoutIntent.includes(HANDOFF_CHECKPOINT_FORMAT));
	assert.equal(withoutIntent.includes("Handoff intent:"), false);

	const withIntent = buildHandoffPrompt("[User]: hi", "Migrate auth to OAuth");
	assert.ok(withIntent.includes("Handoff intent: Migrate auth to OAuth"));
	assert.ok(withIntent.includes("Drop unrelated dead ends"));
});

test("extractAssistantText returns joined visible text blocks only", () => {
	const text = extractAssistantText({
		model: [
			{
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "hidden" },
					{ type: "text", text: "Part 1 " },
					{ type: "text", text: "Part 2" },
				],
			},
		] as never,
	});
	assert.equal(text, "Part 1 Part 2");
	assert.equal(extractAssistantText(undefined), "");
	assert.equal(extractAssistantText({ model: [{ role: "user", content: "not assistant" }] as never }), "");
});

test("summaryThinkingLevelOf keeps off and caps reasoning levels at low", () => {
	assert.equal(summaryThinkingLevelOf("off"), "off");
	assert.equal(summaryThinkingLevelOf("minimal"), "low");
	assert.equal(summaryThinkingLevelOf("low"), "low");
	assert.equal(summaryThinkingLevelOf("medium"), "low");
	assert.equal(summaryThinkingLevelOf("high"), "low");
	assert.equal(summaryThinkingLevelOf("xhigh"), "low");
	assert.equal(summaryThinkingLevelOf(undefined), "low");
});

const SUMMARY = "## Goal\nShip it.\n\n## Next Steps\n1. Title: the page needs one.";

test("splitTitle takes the title off the summary, however the model dressed it up", () => {
	for (const line of [
		"Title: Rotate the staging secret",
		"**Title:** Rotate the staging secret",
		'# Title: "Rotate the staging secret."',
		"title : [Rotate the staging secret]",
	])
		assert.deepEqual(
			splitTitle(`${line}\n\n${SUMMARY}`),
			{ title: "Rotate the staging secret", summary: SUMMARY },
			line,
		);
	assert.deepEqual(splitTitle(`Here it is:\n\nTitle: Fix \`login\`\n${SUMMARY}`), {
		title: "Fix login",
		summary: `Here it is:\n\n${SUMMARY}`,
	});
});

test("splitTitle finds no title where the model gave none, and keeps the summary whole", () => {
	assert.deepEqual(splitTitle(SUMMARY), { title: undefined, summary: SUMMARY });
	assert.deepEqual(splitTitle(`Title: "…"\n${SUMMARY}`), { title: undefined, summary: SUMMARY });
	assert.deepEqual(splitTitle(""), { title: undefined, summary: "" });
});

test("property: a title is one short line cut at a word, and no summary text is lost", () => {
	const rng = mulberry32(20261226);
	for (let i = 0; i < 500; i += 1) {
		const words = Array.from(
			{ length: randomInt(rng, 1, 14) },
			() => randomBase(rng).replace(/[^a-z0-9]/gi, "") || "x",
		);
		const { title, summary } = splitTitle(`Title: ${words.join("  ")}\n${SUMMARY}`);
		assert.equal(summary, SUMMARY);
		assert.ok(title !== undefined && title.length > 0 && title.length <= MAX_TITLE_LENGTH, title);
		const whole = words.join(" ");
		assert.ok(whole.startsWith(title));
		if (whole.length <= MAX_TITLE_LENGTH) assert.equal(title, whole);
		// Cut inside a word only where the word alone is most of the title.
		else
			assert.ok(whole[title.length] === " " || title.lastIndexOf(" ") <= MAX_TITLE_LENGTH / 2, `${title}|${whole}`);
	}
});

test("nameFromPrompt: the first line with words, as short as a title; none where nothing was asked", () => {
	assert.equal(
		nameFromPrompt("\n  Which codes should we alert on?  \nA short list."),
		"Which codes should we alert on?",
	);
	assert.equal(nameFromPrompt("word ".repeat(40))!.length <= MAX_TITLE_LENGTH, true);
	assert.equal(nameFromPrompt(undefined), undefined);
	assert.equal(nameFromPrompt(" \n "), undefined);
	assert.equal(nameFromPrompt("---"), undefined);
});
