// Where GitHub is reached, and whose a token is. `GITHUB_MCP_STAND_IN` (an origin) puts one server in GitHub's place:
// the tests' stand-in.

import { type Context, invalid, type MessageData } from "@earendil-works/pi-roam/v1";
import type { Account } from "./contract.ts";
import { messages } from "./messages.ts";

const standIn = (): string | undefined => process.env.GITHUB_MCP_STAND_IN;

/** GitHub's hosted MCP server, the one address the token is sent to besides GitHub's API. */
export const mcpUrl = (): string => `${standIn() ?? "https://api.githubcopilot.com"}/mcp/`;

const userUrl = (): string => `${standIn() ?? "https://api.github.com"}/user`;

/** Whose `token` is, as GitHub says; refused in the reader's words when it is nobody's or GitHub can't say. */
export async function accountOf(token: string, context: Context): Promise<Account> {
	// Anything else can't be sent as a header.
	if (!/^[\x21-\x7e]+$/.test(token)) throw refusal("bad token", messages.message("badToken"));
	const response = await fetch(userUrl(), {
		headers: {
			Accept: "application/vnd.github+json",
			Authorization: `Bearer ${token}`,
			"User-Agent": "pi-roam-github-mcp",
			"X-GitHub-Api-Version": "2022-11-28",
		},
		signal: context.abortSignal ?? null,
	}).catch(() => {
		context.abortSignal?.throwIfAborted();
		throw refusal("GitHub unreachable", messages.message("unreachable"));
	});
	const user = (await response.json().catch(() => undefined)) as { readonly login?: unknown } | undefined;
	if (response.status === 401) throw refusal("token refused", messages.message("refusedToken"));
	if (!response.ok || typeof user?.login !== "string")
		throw refusal(`GitHub answered ${response.status}`, messages.message("githubFailed", response.status));
	return { login: user.login, expiresAt: expiryOf(response.headers.get("github-authentication-token-expiration")) };
}

/** When a token ends, from GitHub's header (`2027-03-28 14:21:11 UTC`, or with an offset); `null` for none. */
export function expiryOf(header: string | null): number | null {
	const at = header === null ? Number.NaN : Date.parse(header);
	return Number.isNaN(at) ? null : at;
}

const refusal = (why: string, message: MessageData) => invalid("args", `github-mcp: ${why}`, { message });
