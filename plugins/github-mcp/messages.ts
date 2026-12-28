// The texts people read.

import { githubPlugin } from "./plugin.ts";

export const messages = githubPlugin.messages({
	en: {
		kindTitle: "GitHub account",
		tickRead: "Read",
		tickEdit: "Sign in and out",

		// The MCP server's own settings
		source: "the GitHub account in Settings → Things → GitHub",
		sourceSignedOut: "GitHub has no valid token. An admin gives one in Settings → Things → GitHub.",

		// The account's settings
		about: "Agents use GitHub's hosted MCP server as the account this token belongs to.",
		createToken: "Create a token on GitHub",
		signedInAs: "Signed in as",
		signedOut: "Not signed in",
		expires: "Token expires",
		noExpiry: "GitHub gave no date",
		token: "Personal access token",
		newToken: "Replace the token",
		signIn: "Sign in",
		signOut: "Sign out",
		serverHint: "The MCP server “github” is in Settings → Things. Move or share it to choose which agents get it.",

		// What GitHub, or the token, can be wrong with
		badToken: "That isn't a token: it has spaces or characters no GitHub token has.",
		refusedToken: "GitHub refused that token. It may be mistyped, expired or revoked.",
		unreachable: "GitHub couldn't be reached to check the token. Try again.",
		githubFailed: (status: number) => `GitHub couldn't check the token (HTTP ${status}). Try again.`,
	},
});
