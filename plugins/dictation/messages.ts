// The texts people read.

import { dictationPlugin } from "./plugin.ts";

export const messages = dictationPlugin.messages({
	en: {
		// The microphone
		dictate: "Dictate (right-click for options)",
		stop: (time: string) => `Stop and insert, ${time}. Esc cancels`,
		transcribing: "Turning speech into text…",
		noMicrophone: "This browser gives no microphone to this page. It needs HTTPS and your permission.",
		denied: "The microphone is blocked for this page. Allow it in the browser's site settings.",
		recorderFailed: "The recording couldn't be started.",
		nothingHeard: "No speech heard",

		// Its options
		options: "Voice dictation",
		engine: "Speech model",
		qwen: "Qwen3-ASR 1.7B",
		qwenHint: "Expects your words and the chat's names",
		cohere: "Cohere Transcribe 2",
		cohereHint: "Faster, but takes no words to expect",
		clean: "Leave out um and uh",
		last: (engine: string, ms: number) => `Last: ${engine}, ${ms} ms`,
		lastTerms: (engine: string, ms: number, terms: number) => `Last: ${engine}, ${ms} ms, ${terms} words expected`,
		setUp: "Speech service settings",

		// The service, and what can be wrong with it
		kindTitle: "Voice dictation",
		tickRead: "Read",
		tickEdit: "Change the service",
		checking: "Checking the service…",
		ready: (terms: number) => `The service is ready. It knows ${terms} words of its own.`,
		notSetUp: "No speech-to-text service is set up. An admin gives its address and token in Settings.",
		unreachable: "The speech-to-text service can't be reached.",
		refusedToken: "The speech-to-text service refused the token.",
		busy: "The speech-to-text service is busy. Try again in a few seconds.",
		tooLong: "That recording is too long.",
		service: "The speech-to-text service failed.",
		serviceSaid: (detail: string) => `The speech-to-text service said: ${detail}`,

		// Its settings
		address: "Address",
		badAddress: "Give the service's address, such as https://speech.example.com",
		token: "Token",
		tokenKept: "Kept in Pi's vault",
		tokenNone: "None yet",
		save: "Save",
		language: "Language",
		badLanguage: "Give a language code, such as en or de",
		words: "Words to expect",
		wordsHint:
			"Names and terms it should spell right, separated by commas. Chat and project names are added by themselves.",
		badWords: (most: number) => `At most ${most} words, each up to 64 characters`,
	},
});
