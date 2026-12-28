# GitHub MCP

Connects agents to [GitHub's hosted MCP server](https://github.com/github/github-mcp-server/blob/main/docs/remote-server.md) with a personal access token kept in Pi's vault. Nothing runs on your machine, and the sign-in survives restarts.

Pi Roam's own **+ New → MCP server** can't sign in there: it registers itself as an app with the service, which GitHub doesn't offer, and it has no field for a token.

## Signing in

1. In Settings, open **Things → GitHub** and press **Create a token on GitHub**.
2. For an organization's repositories, choose the organization as the token's **Resource owner**. It may have to approve the token first; until then the token reads public repositories only.
3. Give the token the repositories and permissions your agents need. GitHub's server can do what the token can, and nothing more.
4. Paste the token and press **Sign in**. Pi asks GitHub whose it is and shows the account and the day the token expires.

This makes an MCP server named `github` at Global, and agents call its tools as `mcp__github__<tool>`.

- **Fewer agents:** move the `github` server to a project, or share it, in its own Settings. It stays there when you sign in again.
- **Another token:** paste it over the last one. Connections in use change to it at once.
- **Signing out** forgets the token. The server stays, and says it needs one.
- **Deleting the server** forgets the token too. Signing in makes the server again.

Only an admin signs in or out: every agent the server reaches acts as this account. There is one account per Pi.

## How it works

The plugin contributes a sign-in source to Pi Roam's MCP plugin (`McpSignInSources`), as Pi Roam's Radius plugin does for its server. The source names the address, `https://api.githubcopilot.com/mcp/`, and gives the token at each request. The token goes there and to `https://api.github.com/user`, which says whose it is; pages and agents never get it. The plugin's store has the token's name in the vault, the account's login and the expiry date.

## Verification

```sh
./scripts/check
```

The tests put a stand-in in GitHub's place (`GITHUB_MCP_STAND_IN`).
