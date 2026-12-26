// The requests to the speech-to-text service, and what its answers mean.

import type { Dictated, Failure, ServiceStatus, SttEngine } from "./contract.ts";
import type { Connected } from "./service.ts";

/** How long the service may take over a recording, and over saying it is there. */
const TRANSCRIBE_MS = 60_000;
const STATUS_MS = 4_000;

/** A recording and how to hear it. */
export type Recording = {
	readonly audio: Uint8Array<ArrayBuffer>;
	readonly type: string;
	readonly engine: SttEngine;
	readonly clean: boolean;
	/** Words to expect beside the service's own and Pi's: the names of the chat dictated in. */
	readonly names: readonly string[];
};

/** `recording` as text. */
export async function transcribe(
	{ address, token, language, words }: Connected,
	{ audio, type, engine, clean, names }: Recording,
	signal: AbortSignal | undefined,
): Promise<Dictated> {
	const answer = await ask(`${address}/v1/audio/transcriptions`, signal, TRANSCRIBE_MS, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${token}`,
			"Content-Type": type,
			"X-STT-Model": engine,
			"X-STT-Language": language,
			"X-STT-Clean": String(clean),
			"X-STT-Terms": encodeURIComponent(JSON.stringify([...names, ...words])),
		},
		body: audio,
	});
	if (answer.kind === "failed") return answer.failure;
	const { text, engine: used, skipped } = answer.said;
	if (typeof text !== "string") return { failed: "service" };
	return {
		text: text.trim(),
		engine: typeof used === "string" ? used : engine,
		inferenceMs: numberIn(answer.said, "inferenceMs"),
		terms: numberIn(answer.said, "termsApplied"),
		silent: skipped !== undefined,
	};
}

/** Whether the service is there and knows the token. */
export async function status({ address, token }: Connected, signal: AbortSignal | undefined): Promise<ServiceStatus> {
	const answer = await ask(`${address}/health`, signal, STATUS_MS, { headers: { Authorization: `Bearer ${token}` } });
	if (answer.kind === "failed") return answer.failure;
	const { status: state, engine } = answer.said;
	if (state !== "ready") return { failed: "service" };
	return { engine: String(engine), terms: numberIn(answer.said, "dictionaryCount") };
}

/** The service's answer: what it said, or why there is none. */
type Answer =
	| { readonly kind: "said"; readonly said: Readonly<Record<string, unknown>> }
	| { readonly kind: "failed"; readonly failure: Failure };

const numberIn = (said: Readonly<Record<string, unknown>>, name: string) => {
	const value = said[name];
	return typeof value === "number" ? value : 0;
};

const failed = (failure: Failure): Answer => ({ kind: "failed", failure });

async function ask(url: string, signal: AbortSignal | undefined, ms: number, request: RequestInit): Promise<Answer> {
	const signals = [AbortSignal.timeout(ms), ...(signal === undefined ? [] : [signal])];
	let response: Response;
	try {
		// A redirect would carry the recording somewhere nobody set up.
		response = await fetch(url, { ...request, redirect: "error", signal: AbortSignal.any(signals) });
	} catch {
		return failed({ failed: "unreachable" });
	}
	const answer: unknown = await response.json().catch(() => undefined);
	const said = typeof answer === "object" && answer !== null ? (answer as Record<string, unknown>) : undefined;
	if (response.ok) return said === undefined ? failed({ failed: "service" }) : { kind: "said", said };
	if (response.status === 401) return failed({ failed: "refusedToken" });
	if (response.status === 413) return failed({ failed: "tooLong" });
	if (response.status === 429) return failed({ failed: "busy" });
	const why = said?.error;
	return failed({ failed: "service", ...(typeof why === "string" ? { detail: why.slice(0, 300) } : {}) });
}
