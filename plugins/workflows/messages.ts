// Texts shown to people in Settings, the Inbox request form, and the Workflows side pane.

import { workflowsPlugin } from "./plugin.ts";

export const messages = workflowsPlugin.messages({
	en: {
		// Ticks
		tickRead: "Read",
		tickUse: "Use",
		tickEdit: "Edit",

		// Kind & Settings
		kindTitle: "Workflows",
		hiddenLine: "Hidden here: sessions here and below do not run repository workflows.",
		repositoryHeading: "Repository",
		repositoryName: "Repository (owner/name)",
		checkoutFolder: "Checkout folder",
		remoteName: "Remote",
		baseBranch: "Base branch",
		worktreesFolder: "Worktrees folder",
		requiredChecks: "Required checks (one per line)",
		ciProfile: "CI profile",
		ciProfileNote:
			"The name of a CI profile of this host. Its operator writes them in chrisbyboston.workflows.json: the command, its configuration and the keys to trust.",
		policyHeading: "Merge policy",
		policyNote: "Without a merge policy, nothing merges.",
		policyTarget: "Applies to",
		policyFor: (target: string) => `For ${target}`,
		policyJson: "What a merge needs (JSON with allows and requires, empty for none)",
		rolesHeading: "Roles",
		rolesNote:
			"Roles define the agents a workflow step can name, with their model, thinking level, instructions and optional tools allowlist.",
		roleName: "Role name",
		roleInstructions: "Instructions",
		roleModel: "Model",
		roleTools: "Tools allowlist (comma-separated, blank for all tools)",
		addRole: "Add role",
		removeRole: "Remove",
		save: "Save",
		clearRepository: "Clear repository",
		notConfigured: "Not configured",
		noPolicy: "None (nothing merges)",
		noRoles: "No roles configured",
		allTools: "All tools",

		// Paused run request (Inbox)
		pauseRequestTitle: "Workflow needs your answer",
		pauseAnswerLabel: "Your answer",
		pauseAnswerPlaceholder: "Tell the workflow how to proceed…",
		pauseSubmit: "Send answer",
		pauseDecline: "Decline",
		pauseStepLabel: (step: string, cause: string) => `Paused at ${step} (${cause})`,

		// Side pane
		paneTitle: "Workflows",
		emptyRuns: "No workflow runs in this session yet.",
		stopRun: "Stop",
		stoppingRun: "Stopping…",
		openAgent: "Open agent",
		needsYou: "Needs you",
		answerInInbox: "Answer",
		stepsHeading: "Steps",
		artifactsHeading: "Revisions",
		ciHeading: "CI",
		reviewsHeading: "Review findings",
		releaseHeading: "Cleanup",
		statusRunning: "Running",
		statusPaused: "Paused",
		statusStopping: "Stopping",
		statusStopped: "Stopped",
		statusFinished: "Finished",
		stepPending: "Pending",
		stepRunning: "Running",
		stepDone: "Done",
		stepPaused: "Paused",
		stepFailed: "Returned",
		verdictPass: "Pass",
		verdictFail: "Fail",
	},
});
