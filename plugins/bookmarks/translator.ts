// Asking a model of this Pi's to translate. It is one request with no tools and no chat, sent from here with the login
// of a model provider signed in to Pi. A provider set up with an address or models of its own is passed over: Pi
// authorizes its requests in a session's worker only.

import type { PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import {
	type Api,
	type Ctx,
	type Model,
	PI_WORKSPACE,
	reportError,
	type StoreSelf,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { ModelProvider, type ProviderId, type ProviderRows, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { createModels, thingAs } from "@earendil-works/pi-roam/v1/server";
import { ModelProviderTypes } from "@earendil-works/pi-roam/v1/server/providers";
import { nearestDefaults } from "@earendil-works/pi-roam/v1/server/sessions";

/** Small and quick, and good at this: asked before the model new chats start on. */
const QUICK = ["claude-haiku-5-5", "gpt-6-luna", "gemini-3.5-flash-lite"];

/** How many models are asked before a post stays as it is: a provider may be down or its quota used up. */
const TRIES = 3;

const TIMEOUT_MS = 180_000;

type Choice = { readonly provider: string; readonly model: string };

/** The models to ask in turn: the quick ones, then `standard`, the model of new chats; without either, the cheapest. */
export function modelsToAsk(
	offered: readonly Pick<ProviderRows, "provider" | "models">[],
	standard: Choice | null,
): Choice[] {
	const all = offered.flatMap(({ provider, models }) =>
		models.map(({ model, cost }) => ({ provider, model, price: cost.output })),
	);
	const asked = [
		...QUICK.flatMap((name) => all.filter(({ model }) => model === name)),
		...all.filter(({ provider, model }) => provider === standard?.provider && model === standard.model),
	];
	const found = asked.length > 0 ? asked : all.toSorted((a, b) => a.price - b.price).slice(0, 1);
	return found.map(({ provider, model }) => ({ provider, model }));
}

export type Said<T> =
	| { readonly kind: "said"; readonly answer: T }
	| { readonly kind: "noModel" }
	| { readonly kind: "failed" };

/** Asks a model of this Pi's; `read` answers undefined for an answer that can't be used, and the next one is asked. */
export function translator(self: StoreSelf<PiRoamPrincipal>) {
	const types = self.registry(ModelProviderTypes);
	const asProvider = thingAs(self, ModelProvider);

	const send = async (
		choice: Choice,
		question: { systemPrompt: string; text: string },
		signal: AbortSignal,
		ctx: Ctx<PiRoamPrincipal>,
	) => {
		const thing = choice.provider as ProviderId;
		const provider = await asProvider({ workspace: PI_WORKSPACE, thing }, ctx);
		const code = await types.value.get(provider.info.value.providerType)?.value.load();
		const use = withTicks(provider, "use");
		if (code === undefined || use === undefined) return undefined;
		const offered = withTicks(await ctx.get(SessionModels, { workspace: PI_WORKSPACE, agents: "new" }), "worker");
		// pi-ai's own definition: `unknown` in the contract's schema.
		const definition = (await offered!.definition(
			{ provider: thing, model: choice.model as never },
			ctx,
		)) as Model<Api>;
		const auth = await use.authorize({}, ctx);
		const models = createModels();
		models.setProvider({
			id: code.id,
			name: code.name,
			auth: { apiKey: { name: code.name, resolve: async () => auth } },
			getModels: () => [definition],
			stream: (model, context, options) => code.stream(model, context, options),
			streamSimple: (model, context, options) => code.streamSimple(model, context, options),
		});
		return models.completeSimple(
			{ ...definition, provider: code.id },
			{
				systemPrompt: question.systemPrompt,
				messages: [{ role: "user", content: question.text, timestamp: Date.now() }],
			},
			{ signal },
		);
	};

	return async <T>(
		question: { readonly systemPrompt: string; readonly text: string },
		read: (answer: string) => T | undefined,
		ctx: Ctx<PiRoamPrincipal>,
	): Promise<Said<T>> => {
		const signal = AbortSignal.timeout(TIMEOUT_MS);
		const offered = await ctx.get(SessionModels, { workspace: PI_WORKSPACE, agents: "new" });
		await until(offered.complete, (complete) => complete, ctx);
		const rows = await withTicks(offered, "worker")!.list({}, ctx);
		let tries = 0;
		for (const choice of modelsToAsk(rows, (await nearestDefaults(PI_WORKSPACE, ctx)).model)) {
			if (tries === TRIES || signal.aborted) break;
			try {
				const message = await send(choice, question, signal, ctx);
				if (message === undefined) continue;
				tries += 1;
				const words = message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
				const answer = message.stopReason === "stop" ? read(words) : undefined;
				if (answer !== undefined) return { kind: "said", answer };
				reportFailure(choice, message.errorMessage ?? `an answer that can't be used (${message.stopReason})`);
			} catch (error) {
				// Its login, its settings or its address: another model may still answer.
				reportFailure(choice, error);
			}
		}
		return { kind: tries === 0 ? "noModel" : "failed" };
	};
}

const reportFailure = ({ model }: Choice, error: unknown) =>
	reportError(`bookmarks: translating with ${model}`, error instanceof Error ? error : new Error(String(error)));
