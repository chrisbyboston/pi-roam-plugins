// Server facet for Voice Dictation: authenticated HTTP proxy from Pi Roam's composer
// to the local M4 Max MLX STT service. Never exposes the bearer token to browsers.

import {
	callerKeyOf,
	checkValue,
	contribute,
	type Ctx,
	defineFacet,
	type Host,
	type PiRoamPrincipal,
	SessionId,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
	Http,
	type HttpRequest,
	type HttpResponse,
	ServerRuntime,
	SessionAccess,
} from "@earendil-works/pi-roam/v1/server";
import { loadSttConfig } from "./config.ts";
import { extractTermsFromNames, mergeContextTerms, parseTermsParam } from "./context-terms.ts";
import {
	type DictationStatus,
	MAX_AUDIO_BYTES,
	STATUS_PATH,
	type SttEngine,
	TRANSCRIBE_PATH,
} from "./contract.ts";
import { dictationPlugin } from "./plugin.ts";

export default defineFacet((host) => {
	contribute(host, dictationPlugin.id("http"), (self) => {
		const runtime = self.registry(ServerRuntime);
		self.contribute(Http, {
			routes: {
				[`GET ${STATUS_PATH}`]: {
					handler: (_request, _ctx) => handleStatus(),
				},
				[`POST ${TRANSCRIBE_PATH}`]: {
					handler: (request, ctx) => handleTranscribe(request, runtime.value, ctx),
				},
			},
		});
	});
});

async function handleStatus(): Promise<HttpResponse> {
	const cfg = await loadSttConfig();
	if (cfg === undefined) {
		const status: DictationStatus = {
			configured: false,
			reachable: false,
			engine: null,
			model: null,
			busy: false,
			models: [],
			dictionaryCount: 0,
			error: "Missing ~/.config/pi/stt.json",
		};
		return { kind: "json", value: status };
	}

	try {
		const res = await fetch(`${cfg.url}/health`, {
			signal: AbortSignal.timeout(3000),
		});
		if (!res.ok) {
			const status: DictationStatus = {
				configured: true,
				reachable: false,
				engine: null,
				model: null,
				busy: false,
				models: [],
				dictionaryCount: 0,
				error: `M4 Max STT returned HTTP ${res.status}`,
			};
			return { kind: "json", value: status };
		}
		const data = (await res.json()) as Record<string, unknown>;
		const status: DictationStatus = {
			configured: true,
			reachable: data["status"] === "ready",
			engine: typeof data["engine"] === "string" ? data["engine"] : null,
			model: typeof data["model"] === "string" ? data["model"] : null,
			busy: Boolean(data["busy"]),
			models: Array.isArray(data["models"])
				? data["models"].filter((m): m is string => typeof m === "string")
				: [],
			dictionaryCount: typeof data["dictionaryCount"] === "number" ? data["dictionaryCount"] : 0,
		};
		return { kind: "json", value: status };
	} catch (error) {
		const status: DictationStatus = {
			configured: true,
			reachable: false,
			engine: null,
			model: null,
			busy: false,
			models: [],
			dictionaryCount: 0,
			error: error instanceof Error ? error.message : "Could not reach M4 Max STT service",
		};
		return { kind: "json", value: status };
	}
}

async function readSessionTerms(
	sessionRaw: string | null,
	runtime: { readonly host: Host<PiRoamPrincipal> },
	ctx: Ctx,
): Promise<string[]> {
	if (!sessionRaw || checkValue(SessionId, sessionRaw) !== undefined) return [];
	const principal = ctx.principal as PiRoamPrincipal | undefined;
	if (principal === undefined || principal.kind !== "person") return [];
	const session = sessionRaw as SessionId;
	const callerKey = callerKeyOf({ kind: "person", person: principal.person });

	try {
		return await runtime.host.root(async (server) => {
			const accessRef = await server.get(SessionAccess, { session, callerKey });
			try {
				const access = accessRef.answer.value;
				if (access === null || !access.ticks.includes("read")) return [];
			} finally {
				accessRef.release();
			}

			const names: string[] = [];
			let parentId: WorkspaceId | null = null;
			const wsRef = await server.get(Workspace, { workspace: session });
			try {
				const info = wsRef.info.value;
				if (info.name) names.push(info.name);
				parentId = info.parent;
			} finally {
				wsRef.release();
			}

			if (parentId !== null) {
				try {
					const parentRef = await server.get(Workspace, { workspace: parentId });
					try {
						if (parentRef.info.value.name) names.push(parentRef.info.value.name);
					} finally {
						parentRef.release();
					}
				} catch {
					// Ignore inaccessible parent workspace.
				}
			}

			return extractTermsFromNames(names);
		}, ctx);
	} catch (error) {
		// Dictation works without the names, only less exactly.
		console.error("[dictation] couldn't read the chat's names:", error);
		return [];
	}
}

async function readAllBytes(stream: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
	const chunks: Uint8Array[] = [];
	let total = 0;
	for await (const chunk of stream) {
		total += chunk.byteLength;
		if (total > MAX_AUDIO_BYTES) {
			throw new RangeError("Audio recording exceeds 25 MiB limit");
		}
		chunks.push(chunk);
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return out;
}

async function handleTranscribe(
	request: HttpRequest,
	runtime: { readonly host: Host<PiRoamPrincipal> },
	ctx: Ctx,
): Promise<HttpResponse> {
	const cfg = await loadSttConfig();
	if (cfg === undefined) {
		return {
			kind: "json",
			status: 503,
			value: { error: "Voice dictation is not configured (~/.config/pi/stt.json missing)." },
		};
	}

	let audio: Uint8Array;
	try {
		audio = await readAllBytes(request.body(MAX_AUDIO_BYTES));
	} catch (error) {
		if (error instanceof RangeError) {
			return { kind: "json", status: 413, value: { error: error.message } };
		}
		return { kind: "json", status: 400, value: { error: "Could not read audio body." } };
	}

	if (audio.byteLength === 0) {
		return { kind: "json", status: 400, value: { error: "Empty audio recording." } };
	}

	const engineParam = request.query.get("engine");
	const engine: SttEngine =
		engineParam === "cohere-transcribe-2" || engineParam === "qwen3-asr"
			? engineParam
			: cfg.engine;
	const cleanParam = request.query.get("clean");
	const clean =
		cleanParam === null ? cfg.clean : cleanParam !== "false" && cleanParam !== "0" && cleanParam !== "no";
	const langParam = request.query.get("language")?.trim();
	const language = langParam || cfg.language;

	const clientTerms = parseTermsParam(request.query.get("terms"));
	const sessionTerms = await readSessionTerms(request.query.get("session"), runtime, ctx);
	const mergedTerms = mergeContextTerms([clientTerms, sessionTerms, cfg.terms]);

	const headers: Record<string, string> = {
		Authorization: `Bearer ${cfg.token}`,
		"Content-Type": request.headers.get("content-type") || "audio/webm",
		"X-STT-Model": engine,
		"X-STT-Language": language,
		"X-STT-Clean": clean ? "true" : "false",
	};
	if (mergedTerms.length > 0) {
		headers["X-STT-Terms"] = encodeURIComponent(JSON.stringify(mergedTerms));
	}

	const signal = ctx.abortSignal
		? AbortSignal.any([ctx.abortSignal, AbortSignal.timeout(60_000)])
		: AbortSignal.timeout(60_000);

	try {
		const upstream = await fetch(`${cfg.url}/v1/audio/transcriptions`, {
			method: "POST",
			headers,
			body: Buffer.from(audio),
			signal,
		});
		const text = await upstream.text();
		let parsed: unknown;
		try {
			parsed = JSON.parse(text);
		} catch {
			parsed = { error: `Unexpected STT response (HTTP ${upstream.status})` };
		}
		return {
			kind: "json",
			status: upstream.status,
			value: parsed as never,
		};
	} catch (error) {
		const msg = error instanceof Error ? error.message : "Failed to reach M4 Max STT service";
		return {
			kind: "json",
			status: 503,
			value: { error: `M4 Max STT unreachable: ${msg}` },
		};
	}
}
