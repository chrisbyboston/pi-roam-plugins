# GitHub MCP

Connects agents to [GitHub's hosted MCP server](https://github.com/github/github-mcp-server/blob/main/docs/remote-server.md) with personal access tokens kept in Pi's vault, a different GitHub account for each project if you like. Nothing runs on your machine, and sign-ins survive restarts.

Pi Roam's own **MCP server** can't sign in there: it registers itself as an app with the service, which GitHub doesn't offer, and it has no field for a token.

## Adding an account

1. Open the project's Settings, press **New here** and choose **GitHub account**.
2. Press **Create a token on GitHub**, in a browser signed in to GitHub as that account. For an organization's repositories, choose the organization as the token's **Resource owner**. It may have to approve the token first; until then the token reads public repositories only.
3. Give the token the repositories and permissions the project's agents need. GitHub's server can do what the token can, and nothing more.
4. Paste the token and press **Sign in**. Pi asks GitHub whose it is and shows the account and the day the token expires.

The project's agents, and those of the projects below it, now have GitHub's tools as `mcp__github__<tool>`, through an MCP server named `github` that signing in adds beside the account. Other projects don't see either.

## Several accounts

- **One for each project:** add an account in each. Each has its own token and MCP server. The same GitHub account in two projects can have two tokens, with different permissions.
- **One for most projects:** add it at Global. In a project with an account of its own, `mcp__github__<tool>` is the project's; Global's tools stay available under a longer name. To leave them out, choose **Disable here** on Global's `github` server in that project's Settings, which covers everything below it too.

## Changing one

- **Another token:** paste it over the last one. Connections in use change to it at once.
- **Signing out** forgets the token. The MCP server stays, and says it needs one.
- **Deleting the MCP server** forgets the token too. Signing in makes the server again.
- **Deleting the account** deletes its token and MCP server.

People at Editor of a place add accounts there. Whoever added one, and admins, sign it in and out. Everyone there sees whose account it is, never the token.

## How it works

The plugin contributes a sign-in source for each account to Pi Roam's MCP plugin (`McpSignInSources`), as Pi Roam's Radius plugin does for its server. A source names the address, `https://api.githubcopilot.com/mcp/`, and gives its account's token at each request. A token goes there and to `https://api.github.com/user`, which says whose it is; pages and agents never get it. The plugin's store has each token's name in the vault, the account's login and the expiry date.

Adding or deleting an account reconnects the MCP servers of the others: Pi Roam does so when the list of sources changes. Signing in and out doesn't.

## Verification

```sh
./scripts/check
```

The tests put a stand-in in GitHub's place (`GITHUB_MCP_STAND_IN`).
