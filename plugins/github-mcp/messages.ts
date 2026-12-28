// The texts people read.

import { githubPlugin } from "./plugin.ts";

export const messages = githubPlugin.messages({
	en: {
		kindTitle: "GitHub account",
		tickRead: "Read",
		tickEdit: "Sign in and out",

		// The MCP server's own settings
		source: "its GitHub account",
		sourceSignedOut: "Its GitHub account has no valid token. Give it one in that account's settings.",

		// The account's settings
		about: "Agents here and below use GitHub's hosted MCP server as the account this token belongs to.",
		createToken: "Create a token on GitHub",
		signedInAs: "Signed in as",
		signedOut: "Not signed in",
		expires: "Token expires",
		noExpiry: "GitHub gave no date",
		token: "Personal access token",
		newToken: "Replace the token",
		signIn: "Sign in",
		signOut: "Sign out",
		serverHint: "Its tools come from the MCP server “github” beside it.",

		// What GitHub, or the token, can be wrong with
		badToken: "That isn't a token: it has spaces or characters no GitHub token has.",
		refusedToken: "GitHub refused that token. It may be mistyped, expired or revoked.",
		unreachable: "GitHub couldn't be reached to check the token. Try again.",
		githubFailed: (status: number) => `GitHub couldn't check the token (HTTP ${status}). Try again.`,

		// What a sign-in can meet here
		serverDeleted: "The account's MCP server was deleted during the sign-in. Sign in again.",
	},
});
