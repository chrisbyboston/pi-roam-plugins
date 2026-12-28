// The texts people read.

import { slackPlugin } from "./plugin.ts";

export const messages = slackPlugin.messages({
	en: {
		kindTitle: "Slack account",
		tickRead: "Read",
		tickUse: "Use read-state tools",
		tickEdit: "Configure and sign in",

		// The MCP server's own settings
		source: "its Slack account",
		sourceSignedOut: "Its Slack account isn't signed in. Sign in from that account's settings.",

		// The account's settings
		about: "Agents here and below use Slack's hosted MCP server as you, through an internal Slack app of your own with MCP enabled.",
		status: "Status",
		signedInAs: "Signed in as",
		signedOut: "Not signed in",
		signingIn: "Waiting for you to finish signing in on Slack…",
		openSignIn: "Open Slack to sign in",
		workspace: "Workspace",
		scopes: "Scopes",
		scopesCount: (count: number) => `${count} user scopes`,
		expires: "Token expires",
		noExpiry: "Does not expire",
		autoRefresh: (when: string) => `${when} (refreshes automatically)`,
		signIn: "Sign in with Slack",
		signOut: "Sign out",
		cancel: "Cancel",
		serverHint: "Its tools come from the MCP server “slack” beside it.",

		// Slack app setup
		appTitle: "Slack app",
		appNote:
			"Slack's MCP server doesn't allow automatic app registration. Create an internal Slack app from the manifest below, then paste its Client ID and Client Secret from Basic Information.",
		redirectUrl: "Redirect URL",
		copyRedirect: "Copy URL",
		copyManifest: "Copy manifest",
		copied: "Copied",
		createApp: "Create a Slack app",
		clientId: "Client ID",
		clientSecret: "Client Secret",
		secretKept: "Kept in Pi's vault — leave blank to keep it",
		secretNone: "Paste from Basic Information",
		saveApp: "Save app",

		// What Slack, or the input, can be wrong with
		badClientId: "Enter a valid Slack Client ID (no spaces or control characters).",
		badClientSecret: "Enter a valid Slack Client Secret (no spaces or control characters).",
		needsApp: "Save the Slack app's Client ID and Client Secret before signing in.",
		badOrigin: "Pi couldn't build a valid HTTPS or localhost return URL for this sign-in.",
		callbackUnavailable: "Pi's browser return route is unavailable. Try again after Pi finishes starting.",
		denied: "Slack didn't complete the sign-in. You may have cancelled it or the app may need workspace approval.",
		unreachable: "Slack couldn't be reached. Check the connection and try again.",
		slackFailed: (code: string) => `Slack refused the request (${code}).`,
		slackHttpFailed: (status: number) => `Slack couldn't finish the request (HTTP ${status}). Try again.`,
		badResponse: "Slack returned an unexpected response.",
	},
});
