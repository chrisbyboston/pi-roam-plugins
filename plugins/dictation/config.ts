// Reads M4 Max STT endpoint settings from ~/.config/pi/stt.json (with env overrides).

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SttEngine } from "./contract.ts";

export type SttConfig = {
	readonly url: string;
	readonly token: string;
	readonly engine: SttEngine;
	readonly language: string;
	readonly clean: boolean;
	readonly terms: readonly string[];
};

const DEFAULT_CONFIG_PATH = join(homedir(), ".config", "pi", "stt.json");

function normalizeEngine(value: unknown): SttEngine {
	return value === "cohere-transcribe-2" ? "cohere-transcribe-2" : "qwen3-asr";
}

function normalizeUrl(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim().replace(/\/+$/, "");
	if (!trimmed) return undefined;
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
		return parsed.toString().replace(/\/+$/, "");
	} catch {
		return undefined;
	}
}

export async function loadSttConfig(configPath = DEFAULT_CONFIG_PATH): Promise<SttConfig | undefined> {
	let fileData: Record<string, unknown> = {};
	try {
		const raw = await readFile(configPath, "utf8");
		const parsed: unknown = JSON.parse(raw);
		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
			fileData = parsed as Record<string, unknown>;
		}
	} catch {
		// Fall back to environment variables only when config file is absent or unreadable.
	}

	const url = normalizeUrl(process.env["PI_STT_URL"] ?? fileData["url"]);
	const tokenRaw = process.env["PI_STT_TOKEN"] ?? fileData["token"];
	const token = typeof tokenRaw === "string" ? tokenRaw.trim() : "";
	if (url === undefined || token.length < 16) return undefined;

	const langRaw = fileData["language"];
	const language = typeof langRaw === "string" && langRaw.trim().length > 0 ? langRaw.trim() : "en";
	const clean = typeof fileData["clean"] === "boolean" ? fileData["clean"] : true;
	const termsRaw = Array.isArray(fileData["terms"]) ? fileData["terms"] : [];
	const terms = termsRaw.filter((t): t is string => typeof t === "string" && t.trim().length > 0);

	return {
		url,
		token,
		engine: normalizeEngine(fileData["engine"]),
		language,
		clean,
		terms,
	};
}
