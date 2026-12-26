// User-facing messages for the Learn app.

import { learnPlugin } from "./plugin.ts";

export const messages = learnPlugin.messages({
	en: {
		app: "Learn",
		backHome: "Home",
		whatToLearn: "What do you want to learn?",
		composerPlaceholder: "Ask about any concept, subject, or repo…",
		newChat: "New",
		sessionName: "New lesson",
		tutorTitle: "Visual tutor",
		tickRead: "Use tutor mode",
		chats: "Chats",
		showChats: "Show chats",
		hideChats: "Hide chats",
		noChatsYet: "Start a chat to learn any concept or repo.",
		openFull: "Open full screen",
		expandVisual: "Expand height",
		compactVisual: "Compact height",
		openThing: (name: string) => `Open ${name}`,
		notAvailable: "Not available",
		piUnavailable: "Unable to load your workspace.",
		cantStartHere: "Unable to start a new chat here right now.",
		chooseModelFirst: "Choose a model before starting a chat.",
		failedLabel: "The answer failed",
		failedSpending: "This model’s provider has reached its spending limit. Switch to another provider to keep learning.",
		failedBusy: "This model is busy or over its usage limit. Wait a moment, or switch models.",
		failedSignIn: "Pi couldn’t sign in to this model’s provider. Switch models, or check the sign-in under Models.",
		failedProvider: "This model’s provider is having trouble. Try again, or switch models.",
		failedOther: "The tutor couldn’t answer.",
		failedDetails: "Details",
		switchModel: "Switch model",
		tryAgain: "Try again",
		/** What Try again sends, as the person's message. */
		tryAgainMessage: "Please try again.",
	},
});
