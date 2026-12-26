// Shared constants and types for Voice Dictation.

import { dictationPlugin } from "./plugin.ts";

/** Authenticated POST route accepting raw audio bytes and returning transcribed text. */
export const TRANSCRIBE_PATH = dictationPlugin.route("transcribe");

/** Authenticated GET route reporting M4 Max STT service reachability and active engine (never the token). */
export const STATUS_PATH = dictationPlugin.route("status");

/** Maximum accepted audio upload size (matches the M4 Max STT daemon). */
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

export type SttEngine = "qwen3-asr" | "cohere-transcribe-2";

export type DictationStatus = {
	readonly configured: boolean;
	readonly reachable: boolean;
	readonly engine: string | null;
	readonly model: string | null;
	readonly busy: boolean;
	readonly models: readonly string[];
	readonly dictionaryCount: number;
	readonly error?: string;
};

export type TranscriptionResponse = {
	readonly text: string;
	readonly rawText: string;
	readonly engine: string;
	readonly model?: string;
	readonly durationMs: number;
	readonly inferenceMs: number;
	readonly totalMs?: number;
	readonly termsApplied?: number;
	readonly skipped?: string;
};
