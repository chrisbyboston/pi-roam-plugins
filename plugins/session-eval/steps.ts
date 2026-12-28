// The inspected session's messages in brief: what a trace row, a failure, a search hit and a summary are made of. A
// brief text that was cut ends in "…", so nobody takes it for the whole.
import type { EntryRecord, Message, ToolResultMessage } from "@earendil-works/pi-roam/v1/worker";

export type AssistantMessage = Extract<Message, { role: "assistant" }>;
type Call = Extract<AssistantMessage["content"][number], { type: "toolCall" }>;
type Nested = { name: string; status: string; args?: string; error?: string; durationMs?: number };

export const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max)}…`);

export function textOf(m: Message): string {
	if (typeof m.content === "string") return m.content;
	return m.content.map((p) => (p.type === "text" ? p.text : "")).join("");
}
export const thoughtOf = (m: AssistantMessage) =>
	m.content.map((p) => (p.type === "thinking" ? p.thinking : "")).join("");
export const callsOf = (m: AssistantMessage): Call[] => m.content.filter((p) => p.type === "toolCall");

/** A call's arguments as a person would read them: the command, code or path alone when that is what was asked. */
export function argsOf(args: unknown): string {
	if (typeof args !== "object" || args === null) return String(args ?? "");
	const { command, code, path, ...rest } = args as Record<string, unknown>;
	const main = [command, code, path].filter((v) => typeof v === "string");
	const others = Object.keys(rest).length > 0 || main.length === 0 ? JSON.stringify(rest) : "";
	return [...main, others].filter(Boolean).join(" ");
}

/** The calls a script or another tool made inside `m`: Code Mode records them in `details.calls`. */
export function nestedOf(m: ToolResultMessage): readonly Nested[] {
	if (m.nestedCalls)
		return m.nestedCalls.calls.map(({ arguments: args, argumentsBytes, ...c }) => ({
			...c,
			args: args === undefined ? `[${argumentsBytes ?? 0} bytes, not recorded]` : argsOf(args),
		}));
	const calls = (m.details as { calls?: unknown } | undefined)?.calls;
	return m.toolName === "codemode" && Array.isArray(calls) ? (calls as Nested[]) : [];
}

export const estimate = (n: number) => Math.ceil(n / 4);
export const toolSize = (tool: { description: string; parameters: unknown }) =>
	tool.description.length + JSON.stringify(tool.parameters).length;
export function size(m: Message): number {
	if (m.role === "system")
		return (
			textOf(m).length +
			Object.values(m.sections ?? {}).reduce((sum, text) => sum + (text?.length ?? 0), 0) +
			(m.toolsAdded ?? []).reduce((sum, t) => sum + toolSize(t), 0)
		);
	if (m.role === "assistant")
		return (
			textOf(m).length +
			thoughtOf(m).length +
			callsOf(m).reduce((n, call) => n + JSON.stringify(call.arguments).length, 0)
		);
	return textOf(m).length;
}
const imagesIn = (m: Message) =>
	typeof m.content === "string" ? 0 : m.content.filter((p) => p.type === "image").length;

/** Message `m` in brief. */
export function step(m: Message) {
	const base = { role: m.role, at: m.timestamp, chars: size(m) };
	if (m.role === "system") {
		const sections = Object.entries(m.sections ?? {});
		return {
			...base,
			sections: sections.filter(([, v]) => v !== null).map(([k]) => k),
			sectionsRemoved: sections.filter(([, v]) => v === null).map(([k]) => k),
			toolsAdded: m.toolsAdded?.map((t) => t.name),
			toolsRemoved: m.toolsRemoved?.map((t) => t.name),
		};
	}
	const preview = clip(textOf(m), 220);
	if (m.role === "assistant") {
		const thought = thoughtOf(m);
		return {
			...base,
			model: m.model,
			provider: m.provider,
			responseModel: m.responseModel,
			api: m.api,
			thinkingLevel: m.thinkingLevel,
			thinkingChars: thought.length,
			thought: thought === "" ? undefined : clip(thought, 220),
			ms: m.durationMs,
			stop: m.stopReason,
			error: m.errorMessage,
			calls: callsOf(m).map((c) => ({
				id: c.id,
				tool: c.name,
				args: clip(argsOf(c.arguments), 240),
				argumentBytes: Buffer.byteLength(JSON.stringify(c.arguments)),
			})),
			usage: m.usage,
			preview,
		};
	}
	if (m.role === "toolResult")
		return {
			...base,
			tool: m.toolName,
			call: m.toolCallId,
			ms: m.durationMs,
			error: m.isError,
			nested: nestedOf(m).map((c) => ({
				name: c.name,
				status: c.status,
				args: c.args === undefined ? undefined : clip(c.args, 160),
				ms: c.durationMs,
				error: c.error,
			})),
			nestedComplete: m.nestedCalls?.complete,
			images: imagesIn(m),
			preview,
		};
	return { ...base, images: imagesIn(m), preview };
}

/** Entry `e` in brief: a trace row. */
export const row = (e: EntryRecord) => ({
	entry: e.id,
	kind: e.kind,
	task: e.byTaskId,
	dataBytes: e.data === undefined ? 0 : Buffer.byteLength(JSON.stringify(e.data)),
	head: e.head,
	messages: e.model?.map(step),
});

/**
 * Tool result `m` when it is flagged as failed, or a call inside it is: even a successful script can hold failed calls.
 * Words like "error" in successful output don't count: `search` finds those.
 */
export function failureOf(m: ToolResultMessage) {
	const nested = nestedOf(m).filter((c) => c?.status === "error");
	if (!m.isError && nested.length === 0) return undefined;
	const output = textOf(m).trim();
	return {
		tool: m.toolName,
		call: m.toolCallId,
		at: m.timestamp,
		ms: m.durationMs,
		error: m.isError,
		// Shell exit codes and the final exception are often at the end of long output.
		excerpt: output.length <= 440 ? output : `${output.slice(0, 160)} … ${output.slice(-280)}`,
		nestedErrors: nested.length,
		nested: nested.slice(0, 4).map((c) => ({
			tool: c.name,
			args: c.args === undefined ? undefined : clip(c.args, 160),
			error: typeof c.error === "string" ? clip(c.error, 180) : undefined,
		})),
	};
}

/** The strings in `value`, one per line: arguments as they were meant, not as JSON escapes them. */
function strings(value: unknown): string {
	if (typeof value === "string") return value;
	if (typeof value !== "object" || value === null) return String(value ?? "");
	return Object.entries(value)
		.map(([key, item]) => (Array.isArray(value) ? strings(item) : `${key}: ${strings(item)}`))
		.join("\n");
}

/** Everything `search` looks through in `m`, with where each text sits. */
export function textsOf(m: Message): { where: string; text: string }[] {
	const texts = [{ where: "text", text: textOf(m) }];
	if (m.role === "assistant") {
		texts.push({ where: "reasoning", text: thoughtOf(m) });
		for (const c of callsOf(m)) texts.push({ where: `arguments of ${c.name}`, text: strings(c.arguments) });
		if (m.errorMessage) texts.push({ where: "model error", text: m.errorMessage });
	}
	if (m.role === "toolResult")
		for (const c of nestedOf(m))
			texts.push({ where: `nested call of ${c.name}`, text: `${c.args ?? ""}\n${c.error ?? ""}` });
	if (m.role === "system") {
		for (const [name, text] of Object.entries(m.sections ?? {}))
			texts.push({ where: `prompt section ${name}`, text: text ?? "" });
		for (const t of m.toolsAdded ?? []) texts.push({ where: `description of ${t.name}`, text: t.description });
	}
	return texts;
}
