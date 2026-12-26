// The speech service as this Pi keeps it (`ServiceKind`): its settings a value of the thing, its token in Pi's vault.
// `Connection` hands both to this plugin's routes, server code only.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
	arr,
	type FacetHost,
	invalid,
	method,
	nul,
	obj,
	type PiRoamPrincipal,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime, thingServer } from "@earendil-works/pi-roam/v1/server";
import { Secrets, valueUnavailable, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { addressOf, earlierSettings, languageOf } from "./checked.ts";
import { ServiceId, ServiceKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { dictationPlugin } from "./plugin.ts";

/** The service's settings; `token` names its token in the vault (empty: none). */
const Settings = dictationPlugin.thingValue(ServiceKind, "settings", {
	version: 1,
	schema: obj({ address: str(), token: str(), language: str(), words: arr(str()) }),
	empty: { address: "", token: "", language: "en", words: [] },
});

/** What a request to the service needs, its token in plain text. */
const Connected = obj({ address: str(), token: str(), language: str(), words: arr(str()) });
export type Connected = Static<typeof Connected>;

export const Connection = dictationPlugin.local("connection", {
	version: 1,
	params: { service: ServiceId },
	members: {
		/** The service to ask; `null` while it has no address or no token that can be read here. */
		now: method(obj({}), union([Connected, nul()])),
		/** Keeps `token` in the vault in place of the last one; empty: keeps none. */
		keepToken: method(obj({ token: str() })),
		/** Takes over what 0.1 read from `~/.config/pi/stt.json`, if it is there; safe to repeat. */
		takeOver: method(obj({})),
	},
});

/** Serves the speech service's kind on `host`. */
export function serveService(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		Connection,
		({ service }, self) => {
			const settings = Settings.at(self, service);
			const secrets = self.get(Secrets, {});
			const runtime = self.registry(ServerRuntime);
			const keepToken = async (token: string, ctx: Parameters<typeof settings.update>[1]) => {
				const value = new TextEncoder().encode(token);
				const kept = token === "" ? "" : await secrets.put({ thing: service, value }, ctx);
				await settings.update((now) => ({ ...now, token: kept }), ctx);
				await secrets.keepOnly({ thing: service, tokens: kept === "" ? [] : [kept] }, ctx);
				return null;
			};
			return {
				now: async (_args, ctx) => {
					const { address, token, language, words } = settings.value.value;
					if (address === "" || token === "") return null;
					const request = { thing: service, token };
					try {
						const plain = await withSecret(secrets, request, (bytes) => new TextDecoder().decode(bytes), ctx);
						return { address, token: plain, language, words: [...words] };
					} catch (error) {
						if (valueUnavailable(error)) return null;
						throw error;
					}
				},
				keepToken: ({ token }, ctx) => keepToken(token, ctx),
				takeOver: async (_args, ctx) => {
					const file = join(runtime.value.home, ".config", "pi", "stt.json");
					const earlier = earlierSettings(await readFile(file, "utf8").catch(() => ""));
					if (earlier === undefined) return null;
					const { token, ...fields } = earlier;
					await settings.update((now) => ({ ...now, ...fields }), ctx);
					return keepToken(token, ctx);
				},
			};
		},
		{ untraced: true },
	);
	thingServer(host, ServiceKind, {
		values: [Settings],
		implement: ({ thing, self }) => {
			const settings = Settings.at(self, thing);
			const connection = self.get(Connection, { service: thing });
			return {
				address: () => self.derive([settings.value], ([{ address }]) => address),
				hasToken: () => self.derive([settings.value], ([{ token }]) => token !== ""),
				language: () => self.derive([settings.value], ([{ language }]) => language),
				words: () => self.derive([settings.value], ([{ words }]) => words),
				setFields: async ({ address, language, words }, ctx) => {
					const fields = {
						...(address === undefined
							? {}
							: { address: address === "" ? "" : known(addressOf(address), "badAddress") }),
						...(language === undefined ? {} : { language: known(languageOf(language), "badLanguage") }),
						...(words === undefined ? {} : { words: [...words] }),
					};
					return settings.update((now) => ({ ...now, ...fields }), ctx);
				},
				setToken: ({ token }, ctx) => connection.keepToken({ token: token.trim() }, ctx),
			};
		},
		made: async ({ thing }, ctx) => {
			await (await ctx.get(Connection, { service: thing })).takeOver({}, ctx);
		},
	});
}

/** `value`, refused in the reader's words where it was no `what`. */
function known(value: string | undefined, what: "badAddress" | "badLanguage"): string {
	if (value === undefined) throw invalid("args", `dictation: ${what}`, { message: messages.message(what) });
	return value;
}
