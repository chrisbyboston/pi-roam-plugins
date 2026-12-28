// Server facet for Voice Dictation: the speech service's kind (`service.ts`), and the routes the page sends recordings
// to. The service's token stays here.

import {
	type Ctx,
	callerKeyOf,
	checkValue,
	contribute,
	defineFacet,
	type JsonValue,
	type PiRoamPrincipal,
	SessionId,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { Http, type HttpResponse, OneThing, ServerRuntime, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { extractTermsFromNames } from "./context-terms.ts";
import {
	Clean,
	type Dictated,
	Engine,
	MAX_AUDIO_BYTES,
	type ServiceId,
	ServiceKind,
	type ServiceStatus,
	STATUS_PATH,
	SttEngine,
	TRANSCRIBE_PATH,
} from "./contract.ts";
import { dictationPlugin } from "./plugin.ts";
import { type Connected, Connection, serveService } from "./service.ts";
import { status, transcribe } from "./speech-service.ts";

/** What the page sent, in bytes this route reads whole. */
type Sent = { readonly query: URLSearchParams; readonly type: string; readonly audio: Uint8Array<ArrayBuffer> };

export default defineFacet((host, self) => {
	serveService(host);
	self.contribute(Preferences, [Engine, Clean]);
	contribute(host, dictationPlugin.id("http"), (own) => {
		const runtime = own.registry(ServerRuntime);
		/** Runs `use` as the server, for the person who asked. */
		const asServer = <T>(use: (server: Ctx) => Promise<T>, ctx: Ctx) => runtime.value.host.root(use, ctx);
		own.contribute(Http, {
			routes: {
				[`GET ${STATUS_PATH}`]: {
					handler: (_request, ctx) =>
						answered(ctx, async () => {
							const connected = await asServer(connection, ctx);
							return connected === null ? { failed: "notSetUp" } : status(connected, ctx.abortSignal);
						}),
				},
				[`POST ${TRANSCRIBE_PATH}`]: {
					handler: (request, ctx) =>
						answered(ctx, async () => {
							// A larger recording is answered 413 by the body's reader.
							const parts: Uint8Array[] = [];
							for await (const part of request.body(MAX_AUDIO_BYTES)) parts.push(part);
							const audio = new Uint8Array(Buffer.concat(parts));
							const type = request.headers.get("content-type") ?? "audio/webm";
							return dictated({ query: request.query, type, audio }, ctx, asServer);
						}),
				},
			},
		});
	});
});

/** What `answer` says. A page that left hears nothing, and leaving is no failure for Pi to report. */
async function answered(ctx: Ctx, answer: () => Promise<Dictated | ServiceStatus>): Promise<HttpResponse> {
	const value = await answer().catch((error: unknown) => {
		if (ctx.abortSignal?.aborted !== true) throw error;
		return { failed: "unreachable" } as const;
	});
	return { kind: "json", value: value satisfies JsonValue };
}

async function dictated(
	{ query, type, audio }: Sent,
	ctx: Ctx,
	asServer: <T>(use: (server: Ctx) => Promise<T>, ctx: Ctx) => Promise<T>,
): Promise<Dictated> {
	const [connected, names] = await Promise.all([
		asServer(connection, ctx),
		asServer((server) => namesOf(query.get("session") ?? "", ctx, server), ctx).catch((error: unknown) => {
			// Dictation works without the names, only less exactly.
			if (ctx.abortSignal?.aborted !== true) console.error("dictation: couldn't read the chat's names:", error);
			return [];
		}),
	]);
	if (connected === null) return { failed: "notSetUp" };
	const engine = query.get("engine");
	return transcribe(
		connected,
		{
			audio,
			type,
			engine: checkValue(SttEngine, engine) === undefined ? (engine as SttEngine) : Engine.default,
			clean: query.get("clean") !== "false",
			names,
		},
		ctx.abortSignal,
	);
}

/** The speech service as it is set up now; `null` for none. */
async function connection(server: Ctx): Promise<Connected | null> {
	const service = (await server.get(OneThing, { kind: ServiceKind.name })).thing.value;
	// The seeded thing's id is its kind's; empty until it is made, moments after the plugin's first start.
	return service === "" ? null : (await server.get(Connection, { service: service as ServiceId })).now({}, server);
}

/** The names of chat `session` and of the place it is in, as words to expect; none for someone who may not read it. */
async function namesOf(session: string, ctx: Ctx, server: Ctx): Promise<string[]> {
	const caller = ctx.principal as PiRoamPrincipal | undefined;
	if (caller?.kind !== "person" || session === "" || checkValue(SessionId, session) !== undefined) return [];
	const access = await server.get(SessionAccess, {
		session: session as SessionId,
		callerKey: callerKeyOf({ kind: "person", person: caller.person }),
	});
	if (access.answer.value?.ticks.includes("read") !== true) return [];
	const chat = (await server.get(Workspace, { workspace: session as SessionId })).info.value;
	const place = chat.parent === null ? undefined : await server.get(Workspace, { workspace: chat.parent });
	return extractTermsFromNames([chat.name, place?.info.value.name]);
}
