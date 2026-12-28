// User-facing messages for Handoff Chat & Sidequests.

import { handoffChatPlugin } from "./plugin.ts";

export const messages = handoffChatPlugin.messages({
	en: {
		sidequest: "Sidequest",
		newSidequest: "New sidequest",
		open: "Start a sidequest from here",
		count: (n: number) => (n === 1 ? "1 sidequest" : `${n} sidequests`),
		openNamed: (name: string) => `Open sidequest: ${name}`,
		fromThisAnswer: "Sidequests from this answer",
		sidequestsOf: (name: string) => `Sidequests of ${name}`,
		expand: (name: string) => `Show the sidequests of ${name}`,
		collapse: (name: string) => `Hide the sidequests of ${name}`,
		from: (name: string) => `From ${name}`,
		fromArchived: "From an archived chat",
		fromDeleted: "From a deleted chat",
		fromHidden: "From a chat you can't open",
		jump: "Go to the answer it started from",
		explain: "Pi sums up the chat to this point and takes your message from there. The chat you came from stays as it is.",
		placeholder: "What should this sidequest do?",
		justSummarize: "Start without a message",
		summarizing: "Summing up the chat…",
		seconds: (n: number) => `${n}s`,
		draftGone: "This sidequest was never started. Start a new one under any answer.",
		tooLong: "That message is too long to start a sidequest with. Start with the gist, then paste the rest in the sidequest.",
		openFull: "Open as a full chat",
		promote: "Promote sidequest",
		promoteTitle: "Promote to a chat of its own",
		promoteName: "Name",
		promotePlace: "Place in",
		promoteExplain: "It leaves this chat's sidequests, and stays when this chat is archived or deleted.",
		promoteSubmit: "Promote",
		cancel: "Cancel",
	},
});
