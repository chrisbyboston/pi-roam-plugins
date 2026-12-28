// Model Relay on the server: one command on the Pi's private socket (`server.sock`, which only this machine's owner's
// own processes reach) that sends a model request with a login signed in to this Pi. The key is resolved and used here,
// for each request (an expired token refreshed as for any session's), and goes to its own provider's address only; the
// caller gets the provider's answer.

import {
	type Context,
	callerKeyOf,
	checkValue,
	contribute,
	defineFacet,
	type JsonValue,
	type ThingId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { builtInModelProviders } from "@earendil-works/pi-roam/v1/providers";
import { Gives, ServerCommands, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { ModelProviderTypes } from "@earendil-works/pi-roam/v1/server/providers";
import { RELAY_COMMAND, type RelayAnswer, RelayRequest } from "./contract.ts";
import { answerHeaders, headersWith, standInKey, targetOf } from "./forward.ts";
import { modelRelayPlugin } from "./plugin.ts";

/** How long one request may take: a model thinking hard over a long chat. */
const SEND_MS = 10 * 60_000;

export default defineFacet((host) => {
	contribute(host, modelRelayPlugin.id("command"), (self) => {
		const runtime = self.registry(ServerRuntime);
		const types = self.registry(ModelProviderTypes);

		const answer = async (request: RelayRequest, context: Context): Promise<RelayAnswer> => {
			const Kind = builtInModelProviders().find((kind) => kind.name === `pi.providers.${request.provider}`);
			const type = [...types.value].find(([id]) => id === request.provider)?.[1].value;
			if (Kind === undefined || type === undefined) return { kind: "none" };
			return runtime.value.host.root(async (server): Promise<RelayAnswer> => {
				const things = await server.get(Things, {});
				const pi = await things.pi({}, server);
				const owner = callerKeyOf({ kind: "person", person: await things.owner({}, server) });
				const given = (await server.get(Gives, { workspace: pi, callerKey: owner })).answers.value;
				// Those in the Pi itself, which every session has: a project's own login stays the project's.
				const thing = Object.entries(given).find(([, { kind, depth }]) => kind === Kind.name && depth === 0)?.[0];
				if (thing === undefined) return { kind: "none" };
				const provider = await server.get(Kind.contract, { workspace: pi, thing: thing as ThingId as never });
				const { method, status } = provider.info.value;
				if (request.kind === "login")
					return { kind: "login", method, working: status === "signedIn" ? "yes" : "no" };

				const { auth } = await withTicks(provider, "use")!.authorize({}, server);
				const base = auth.baseUrl ?? (await type.load()).baseUrl;
				const target = base === undefined ? undefined : targetOf(base, request.path);
				if (auth.apiKey === undefined || target === undefined) {
					return { kind: "refused", why: `model-relay: ${request.provider} can't be relayed to ${request.path}` };
				}
				const standIn = standInKey(request.provider, method);
				const sent = await fetch(target, {
					method: "POST",
					headers: headersWith(request.headers, standIn, auth.apiKey),
					body: Buffer.from(request.body, "base64"),
					// A redirect could lead the key elsewhere.
					redirect: "error",
					signal: AbortSignal.timeout(SEND_MS),
				});
				// A refusal may quote the key it was sent.
				const body = (await sent.text()).replaceAll(auth.apiKey, standIn);
				return { kind: "sent", status: sent.status, headers: answerHeaders(sent.headers), body };
			}, context);
		};

		self.contribute(ServerCommands, {
			name: RELAY_COMMAND,
			run: async (context, args): Promise<JsonValue> => {
				// A trust boundary: what a process sent on the socket.
				const wrong = checkValue(RelayRequest, args);
				if (wrong !== undefined) return { kind: "refused", why: "model-relay: not a request it knows" };
				return answer(args as RelayRequest, context);
			},
		});
	});
});
