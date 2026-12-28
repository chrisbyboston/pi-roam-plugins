// The Todos plugin's texts.

import { todosPlugin } from "./plugin.ts";

export const messages = todosPlugin.messages({
	en: {
		chooseProject: "Open a project in Coding first, then open Todos from its sidebar.",
		app: "Todos",
		command: "New todo…",
		searchTask: "task",
		searchReminder: "reminder",
		openTodos: (count: number) => `Todos, ${count} open`,
		placeholder: "What needs doing?",
		sessionName: "New todo",
		chooseModelFirst: "Choose a model first.",
		cantStart: "You can't add todos here.",
		loading: "Loading…",
		empty: "Nothing to do.",
		markDone: (name: string) => `Mark “${name}” done`,
		reopen: (name: string) => `Reopen “${name}”`,
		done: "Done",
		noneDone: "Nothing done yet.",
		more: "Show more",
		back: "Back to todos",
	},
});
