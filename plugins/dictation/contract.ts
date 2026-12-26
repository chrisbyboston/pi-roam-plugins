// What every part of Voice Dictation shares: the speech service's kind, the person's own choices, and the two routes the
// page asks. Data only.

import { arr, bool, type IdOf, method, obj, oneOf, opt, type Static, str, viewer } from "@earendil-works/pi-roam/v1";
import { MAX_WORD, MAX_WORDS } from "./checked.ts";
import { messages } from "./messages.ts";
import { dictationPlugin } from "./plugin.ts";

/** Takes a recording as its body (`session`: the chat dictated in, `engine`, `clean`); answers a `Dictated`. */
export const TRANSCRIBE_PATH = dictationPlugin.route("transcribe");

/** Answers whether the service answers, and with which model: a `ServiceStatus`. */
export const STATUS_PATH = dictationPlugin.route("status");

/** The largest recording taken, the service's own limit: some hours of speech as browsers record it. */
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

/** The service's engines: Qwen3-ASR, which takes words to expect, and the faster Cohere Transcribe 2, which takes none. */
export const SttEngine = oneOf("qwen3-asr", "cohere-transcribe-2");
export type SttEngine = Static<typeof SttEngine>;

/**
 * How a person likes to dictate, theirs alone in every browser they sign in on: the engine, and whether to leave out um
 * and uh. Two preferences, so that two changes at once both hold.
 */
export const Engine = dictationPlugin.preference("engine", { version: 1, schema: SttEngine, default: "qwen3-asr" });
export const Clean = dictationPlugin.preference("clean", { version: 1, schema: bool(), default: true });

/**
 * The speech-to-text service recordings go to: one in Pi. Its token goes in and never comes out (`hasToken`). Only an
 * admin changes it: whoever sets the address hears everyone's dictation.
 */
export const ServiceKind = dictationPlugin.thing("service", {
	version: 1,
	state: { address: str(), hasToken: bool(), language: str(), words: arr(str()) },
	methods: {
		/** Changes the fields given. */
		setFields: method(
			obj({
				address: opt(str({ max: 2000 })),
				language: opt(str({ max: 35 })),
				words: opt(arr(str({ min: 1, max: MAX_WORD }), { max: MAX_WORDS })),
			}),
		),
		/** Keeps `token` in Pi's vault in place of the last one; empty: keeps none. */
		setToken: method(obj({ token: str({ max: 1000 }) })),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["address", "hasToken", "language", "words"],
			atLeast: viewer,
		},
		edit: { label: messages.message("tickEdit"), for: "people", gives: ["read", "setFields", "setToken"] },
	},
	seed: { name: "Voice dictation", input: {} },
});

/** The service's id. */
export type ServiceId = IdOf<typeof ServiceKind>;
export const ServiceId = str<ServiceId>();

/** Why a dictation, or a look at the service, came to nothing; `detail`: the service's own words. */
export type Failure = {
	readonly failed: "notSetUp" | "unreachable" | "refusedToken" | "busy" | "tooLong" | "service";
	readonly detail?: string;
};

export type Dictated =
	| {
			readonly text: string;
			readonly engine: string;
			readonly inferenceMs: number;
			/** How many words the engine was told to expect. */
			readonly terms: number;
			/** Nothing to hear: too short, or silence. */
			readonly silent: boolean;
	  }
	| Failure;

export type ServiceStatus = { readonly engine: string; readonly terms: number } | Failure;
