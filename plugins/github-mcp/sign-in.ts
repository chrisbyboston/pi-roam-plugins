// The sign-in to GitHub on the server (`SignIn`): the token in Pi's vault, whose it is, and the MCP server Pi reaches
// GitHub's hosted server through. That server is signed in through this plugin's sign-in source, which fixes its
// address: the token goes to GitHub alone. Pi asks the source for the token at each request, so it is never kept in the
// clear, and a new one is used at once.
//
// Signing in makes the MCP server if there is none, in Pi (Global); moved or shared by an admin, it stays so. Signing out
// leaves it, signed out; deleting it signs out.

import {
	type Context,
	contribute,
	type FacetHost,
	method,
	nul,
	obj,
	type PiRoamPrincipal,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { McpSignInSources } from "@earendil-works/pi-roam/v1/server/mcp";
import { Secrets, valueUnavailable, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { Account, AccountId } from "./contract.ts";
import { accountOf, mcpUrl } from "./github.ts";
import { messages } from "./messages.ts";
import { githubPlugin } from "./plugin.ts";

/** The sign-in kept: whose it is, and the thing and name its token has in the vault. */
const Kept = obj({ account: Account, thing: AccountId, secret: str() });

const SignInDocument = githubPlugin.document("sign-in", {
	schema: obj({ kept: union([Kept, nul()]) }),
	version: 1,
	initial: () => ({ kept: null }),
	persist: true,
	// One small value: a checkpoint each time keeps it a single row.
	checkpointWhen: () => true,
});

export const SignIn = githubPlugin.local("sign-in", {
	version: 1,
	params: {},
	members: {
		account: union([Account, nul()]),
		/** The token's name in the vault: another one for each token (`""`: none). */
		secret: str(),
		signIn: method(obj({ thing: AccountId, token: str() })),
		signOut: method(obj({})),
		/** The token in plain text; `null` while signed out, or where this Pi can't open it (a restore without its key). */
		token: method(obj({}), union([str(), nul()])),
	},
});

/** The sign-in source's name, and the key the MCP server is made under: made again, it is the same thing. */
const SOURCE = githubPlugin.id("account");
const SERVER_KEY = githubPlugin.id("server");

/** What the MCP server is named: its tools' names start `mcp__github__`. */
const SERVER_NAME = "github";

/** Serves `SignIn` on `host`, and contributes the sign-in source. */
export function serveSignIn(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		SignIn,
		(_params, self) => {
			const document = self.document(SignInDocument);
			const secrets = self.get(Secrets, {});
			const things = self.get(Things, {});
			return {
				account: self.derive([document], ([{ kept }]) => kept?.account ?? null),
				secret: self.derive([document], ([{ kept }]) => kept?.secret ?? ""),
				signIn: async ({ thing, token }, ctx) => {
					const account = await accountOf(token, ctx);
					// Before the token is kept: a make that fails leaves the sign-in as it was.
					const workspace = await things.pi({}, ctx);
					const input = { transport: { kind: "http" as const, url: mcpUrl() }, source: SOURCE };
					const by = { kind: "plugin", plugin: githubPlugin.name } as const;
					await makeThing(
						things,
						McpServerKind,
						{ workspace, name: SERVER_NAME, input, by, key: SERVER_KEY },
						ctx,
					);
					const secret = await secrets.put({ thing, value: new TextEncoder().encode(token) }, ctx);
					await self.tx(async (tx) => {
						(await tx.draft(document)).kept = { account, thing, secret };
					}, ctx);
					await secrets.keepOnly({ thing, tokens: [secret] }, ctx);
					return null;
				},
				signOut: async (_args, ctx) => {
					const { kept } = document.value;
					if (kept === null) return null;
					await self.tx(async (tx) => {
						(await tx.draft(document)).kept = null;
					}, ctx);
					await secrets.keepOnly({ thing: kept.thing }, ctx);
					return null;
				},
				token: async (_args, ctx) => {
					const { kept } = document.value;
					if (kept === null) return null;
					try {
						return await withSecret(
							secrets,
							{ thing: kept.thing, token: kept.secret },
							(bytes) => new TextDecoder().decode(bytes),
							ctx,
						);
					} catch (error) {
						if (valueUnavailable(error)) return null;
						throw error;
					}
				},
			};
		},
		// Tokens pass through its methods.
		{ untraced: true },
	);
	contribute(host, githubPlugin.id("mcp-source"), (object) => {
		const signIn = object.get(SignIn, {});
		// Each token's own name changes whenever the sign-in does: out, in, or another token of the same account.
		const changes = object.writable("");
		object.on(signIn.secret, ({ value }) => changes.set(value));
		object.contribute(McpSignInSources, [
			{
				source: SOURCE,
				maker: githubPlugin.name,
				label: messages.message("source"),
				signedOut: messages.message("sourceSignedOut"),
				url: mcpUrl,
				token: async (context: Context) => (await signIn.token({}, context)) ?? undefined,
				changes,
				gone: async (_server, ctx) => {
					await signIn.signOut({}, ctx);
				},
			},
		]);
	});
}
