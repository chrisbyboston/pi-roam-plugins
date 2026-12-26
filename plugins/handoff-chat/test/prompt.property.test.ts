import assert from "node:assert/strict";
import { test } from "node:test";
import {
	baseNameForHandoff,
	buildHandoffPrompt,
	extractAssistantText,
	HANDOFF_CHECKPOINT_FORMAT,
	MAX_TITLE_LENGTH,
	nextHandoffName,
	serializeForHandoff,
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

test("property: serializeForHandoff omits system/thinking and preserves user/assistant/tool text", () => {
	const rng = mulberry32(0x5ec7_0123);
	for (let trial = 0; trial < 150; trial += 1) {
		const secretThinking = `SECRET_THINK_${trial}`;
		const secretSystem = `SECRET_SYS_${trial}`;
		const userText = `USER_MSG_${trial}_${randomInt(rng, 1, 999)}`;
		const assistantText = `ASST_MSG_${trial}_${randomInt(rng, 1, 999)}`;
		const toolText = `TOOL_OUT_${trial}_${randomInt(rng, 1, 999)}`;

		const text = serializeForHandoff([
			{ model: [{ role: "system", content: secretSystem, timestamp: 1 }] as never },
			{ model: [{ role: "user", content: [{ type: "text", text: userText }], timestamp: 2 }] as never },
			{
				model: [
					{
						role: "assistant",
						content: [
							{ type: "thinking", thinking: secretThinking },
							{ type: "text", text: assistantText },
							{ type: "toolCall", id: "c1", name: "read", arguments: { path: "src/app.ts" } },
						],
						timestamp: 3,
					},
				] as never,
			},
			{
				model: [
					{
						role: "toolResult",
						toolCallId: "c1",
						toolName: "read",
						content: [{ type: "text", text: toolText }],
						isError: false,
						timestamp: 4,
					},
				] as never,
			},
		]);

		assert.equal(text.includes(secretThinking), false, "thinking block leaked into serialized handoff");
		assert.equal(text.includes(secretSystem), false, "system prompt leaked into serialized handoff");
		assert.ok(text.includes(`[User]: ${userText}`));
		assert.ok(text.includes(`[Assistant]: ${assistantText}`));
		assert.ok(text.includes("[Tool call: read("));
		assert.ok(text.includes(`[Tool result (read)]: ${toolText}`));
		assert.ok(text.indexOf(userText) < text.indexOf(assistantText));
		assert.ok(text.indexOf(assistantText) < text.indexOf(toolText));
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

test("property: a chat too long to send keeps every word said, and gives up tool output first", () => {
	const rng = mulberry32(77);
	let shortenedChats = 0;
	for (let trial = 0; trial < 200; trial++) {
		const max = randomInt(rng, 6_000, 40_000);
		const said: string[] = [];
		const entries = Array.from({ length: randomInt(rng, 3, 12) }, (_, index) => {
			if (index % 3 === 1) {
				const content = [{ type: "text", text: "log ".repeat(randomInt(rng, 1, 9_000)) }];
				return { model: [{ role: "toolResult", toolName: "bash", content }] };
			}
			const words = `said-${trial}-${index} ${"word ".repeat(randomInt(rng, 0, 40))}`.trim();
			said.push(words);
			const call = { type: "toolCall", name: "write", arguments: { text: "x".repeat(randomInt(rng, 0, 30_000)) } };
			if (index % 3 === 2) return { model: [{ role: "assistant", content: [{ type: "text", text: words }, call] }] };
			return { model: [{ role: "user", content: words }] };
		}) as never;
		const whole = serializeForHandoff(entries);
		const sent = serializeForHandoff(entries, max);
		assert.ok(sent.length <= max, `trial ${trial}: ${sent.length} > ${max}`);
		for (const words of said) assert.ok(sent.includes(words), `trial ${trial} lost: ${words.slice(0, 30)}`);
		if (whole.length <= max) assert.equal(sent, whole, "nothing is left out of a chat that fits");
		else shortenedChats++;
	}
	assert.ok(shortenedChats > 50 && shortenedChats < 200, `${shortenedChats} shortened`);
});

test("words alone too long keep the start, where the rules are, and the end, where the work is", () => {
	const entries = Array.from({ length: 400 }, (_, index) => ({ model: [{ role: "user", content: `turn ${index} ${"words ".repeat(20)}` }] })) as never;
	const sent = serializeForHandoff(entries, 10_000);
	assert.ok(sent.length <= 10_000 && sent.length > 9_000);
	assert.ok(sent.startsWith("[User]: turn 0 ") && sent.includes("turn 399 ") && sent.includes("characters left out"));
});

const SUMMARY = "## Goal\nShip it.\n\n## Next Steps\n1. Title: the page needs one.";

test("splitTitle takes the title off the summary, however the model dressed it up", () => {
	for (const line of ["Title: Rotate the staging secret", "**Title:** Rotate the staging secret", "# Title: \"Rotate the staging secret.\"", "title : [Rotate the staging secret]"])
		assert.deepEqual(splitTitle(`${line}\n\n${SUMMARY}`), { title: "Rotate the staging secret", summary: SUMMARY }, line);
	assert.deepEqual(splitTitle(`Here it is:\n\nTitle: Fix \`login\`\n${SUMMARY}`), { title: "Fix login", summary: `Here it is:\n\n${SUMMARY}` });
});

test("splitTitle finds no title where the model gave none, and keeps the summary whole", () => {
	assert.deepEqual(splitTitle(SUMMARY), { title: undefined, summary: SUMMARY });
	assert.deepEqual(splitTitle(`Title: "…"\n${SUMMARY}`), { title: undefined, summary: SUMMARY });
	assert.deepEqual(splitTitle(""), { title: undefined, summary: "" });
});

test("property: a title is one short line cut at a word, and no summary text is lost", () => {
	const rng = mulberry32(20261226);
	for (let i = 0; i < 500; i += 1) {
		const words = Array.from({ length: randomInt(rng, 1, 14) }, () => randomBase(rng).replace(/[^a-z0-9]/gi, "") || "x");
		const { title, summary } = splitTitle(`Title: ${words.join("  ")}\n${SUMMARY}`);
		assert.equal(summary, SUMMARY);
		assert.ok(title !== undefined && title.length > 0 && title.length <= MAX_TITLE_LENGTH, title);
		const whole = words.join(" ");
		assert.ok(whole.startsWith(title));
		if (whole.length <= MAX_TITLE_LENGTH) assert.equal(title, whole);
		// Cut inside a word only where the word alone is most of the title.
		else assert.ok(whole[title.length] === " " || title.lastIndexOf(" ") <= MAX_TITLE_LENGTH / 2, `${title}|${whole}`);
	}
});
