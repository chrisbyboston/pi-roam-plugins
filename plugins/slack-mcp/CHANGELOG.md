# Changelog

## [0.1.1]

- A first sign-in now names its MCP server before writing the token to the vault and checks the server still exists before and after committing, so deleting the server mid-sign-in leaves the account signed out and revokes the grant at Slack instead of leaving it signed in with a deleted server.
- Deleting an MCP server during a concurrent rotating token renewal now retries if the grant changed while reading the vault, so the newly rotated grant is revoked at Slack instead of the stale one.

## [0.1.0]

- Signs agents in to Slack's hosted MCP server as you, through an internal Slack app of your own, with its secret and your tokens kept in Pi's vault. Each Slack account is added in a project, with an app, a sign-in and an MCP server of its own.
