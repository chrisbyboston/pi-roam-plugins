# Changelog

## [0.1.1]

- Deleting an account's Slack MCP server while its first sign-in was finishing could leave the account signed in with no server, also after a restart. It now ends signed out, the sign-in cancelled at Slack too. An account already in that state is put right by signing out and in again.
- Deleting the MCP server while the token was being renewed ended the old token at Slack and left the new one working. The new one now ends.

## [0.1.0]

- Signs agents in to Slack's hosted MCP server as you, through an internal Slack app of your own, with its secret and your tokens kept in Pi's vault. Each Slack account is added in a project, with an app, a sign-in and an MCP server of its own.
