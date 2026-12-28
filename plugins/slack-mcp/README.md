# Slack MCP

Connects agents to [Slack's hosted MCP server](https://docs.slack.dev/ai/slack-mcp-server/) (`https://mcp.slack.com/mcp`) as you, using an internal Slack app's OAuth credentials and user tokens kept in Pi's vault, a different Slack account for each project if you like. Nothing runs locally, and sign-ins survive restarts.

Pi Roam's built-in **MCP server** can't sign in to Slack directly because Slack doesn't support Dynamic Client Registration and requires a pre-registered Slack app's Client ID and Client Secret using OAuth v2 user authorization (`oauth/v2_user/authorize`, `oauth.v2.user.access`, PKCE `S256`, `client_secret_post`).

## Adding an account

1. Open the project's Settings, press **New here**, and choose **Slack account**.
2. Press **Copy manifest**, then **Create a Slack app** (select **From a manifest** on Slack, pick your workspace, paste the manifest, and create the app). The manifest turns on `is_mcp_enabled: true`, adds the redirect URLs (`<your Pi origin>/x/pi.auth/callback`, `http://localhost`, and `http://127.0.0.1`), and requests all 34 Slack MCP user scopes.
3. From the app's **Basic Information** page, copy the **Client ID** and **Client Secret** into Pi Roam and press **Save app**.
4. Press **Sign in with Slack**, approve the requested user scopes in Slack, and return to Pi Roam.

The project's agents (and projects below it) now have Slack's tools as `mcp__slack__<tool>` through an MCP server named `slack` beside the account.

Slack lets only internal and Marketplace apps use its MCP server, and an internal app belongs to one workspace: each organization needs an app of its own, and may need an admin there to approve it. Add each organization's account in its own project, not at Global: an account serves its project and everything below, so one at Global reaches every project.

## Unread messages

Slack's own tools don't tell what you have read, so the plugin adds three of its own: `unreads`, `conversation_info` and `mark_read`. Slack tells the read state of one conversation at a time, about fifty a minute, so `unreads` finds the conversations active in the last 7 days (`days`: up to 90) through Slack's search and checks those. It answers within 90 seconds, and says how far back it looked and which conversations it didn't check. Slack hands out the messages of about five conversations a minute beside searches: of the others with something new it gives the name alone. Replies inside threads aren't counted.

## Signing out

**Sign out**, deleting the account or its MCP server, or changing the Client ID also cancels the token at Slack (`auth.revoke`); if Slack doesn't confirm, the account's settings say so. Slack gives one person one token per app, so while another account here is signed in as you through the same app, the token stays until the last one signs out. Another program using the same app as you (Codex, Claude Code) is signed out too: give it an app of its own.

## Token rotation

- With token rotation **off** (the manifest default), Slack issues a non-expiring `xoxp-` user token.
- With token rotation **on**, Slack returns a 12-hour expiring token and a rotating `refresh_token`. Pi Roam refreshes proactively 5 minutes before expiry in a serialized per-account lane so concurrent MCP calls never race on a single-use refresh token. A renewal that fails is tried again; only Slack refusing it signs the account out.

## How it works

The plugin registers an `McpSignInSources` source per account pointing at `https://mcp.slack.com/mcp`, reusing Pi Roam's `OAuthReturnReceiver` (`GET /x/pi.auth/callback`). Client Secrets, access tokens, and refresh tokens are encrypted in Pi's vault (`pi.secrets`) and never exposed to web pages or agents.

## Verification

```sh
./scripts/check
```

Tests put a local HTTP stand-in in Slack's place (`SLACK_MCP_STAND_IN`).
