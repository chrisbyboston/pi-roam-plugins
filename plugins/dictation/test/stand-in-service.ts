// A stand-in for the speech-to-text service, and a Pi set up to use it, as its admin sets it up.

import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { BACKGROUND_CONTEXT, type Ctx, type PersonId, type Reference, until } from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { type TestServer, within } from "@earendil-works/pi-roam/v1/testing";
import { ownerOf, piOf } from "../../../test-support/chats.ts";
import { type ServiceId, ServiceKind } from "../contract.ts";

export const TOKEN = "a-stand-in-token-of-this-test";

export type Asked = { readonly headers: IncomingHttpHeaders; readonly body: Buffer };

/** The service, its answers to recordings as the test sets them (`answer`), what it was asked in `asked`. */
export async function standInService() {
	const asked: Asked[] = [];
	const now = {
		status: 200,
		answer: { text: "Hello there.", engine: "qwen3-asr", inferenceMs: 12, termsApplied: 3 } as object,
	};
	const service = createServer(async (request, response) => {
		const parts: Buffer[] = [];
		for await (const part of request) parts.push(part);
		const say = (status: number, answer: object) =>
			response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(answer));
		if (request.headers.authorization !== `Bearer ${TOKEN}`) return say(401, { error: "Wrong or missing token" });
		if (request.url === "/health") return say(200, { status: "ready", engine: "qwen3-asr", dictionaryCount: 26 });
		asked.push({ headers: request.headers, body: Buffer.concat(parts) });
		return say(now.status, now.answer);
	});
	await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
	return {
		asked,
		now,
		address: `http://127.0.0.1:${(service.address() as AddressInfo).port}`,
		close: () => new Promise<void>((resolve) => void service.close(() => resolve())),
	};
}

/** Runs `use` with the speech service's settings as `person` holds them. */
export async function withService<T>(
	server: TestServer,
	person: PersonId,
	use: (service: Reference<typeof ServiceKind.contract>, ctx: Ctx) => Promise<T>,
): Promise<T> {
	const workspace = await piOf(server);
	const thing = await serviceOf(server);
	const principal = { kind: "person", person, name: "Someone" } as const;
	return server.host.root(
		async (root) => use(await root.get(ServiceKind.contract, { workspace, thing }), root),
		BACKGROUND_CONTEXT,
		{ principal },
	);
}

/** The speech service's thing, once it is made. */
export const serviceOf = (server: TestServer): Promise<ServiceId> =>
	server.host.root(async (root) => {
		const seeded = await root.get(OneThing, { kind: ServiceKind.name });
		await until(seeded.thing, (id) => id !== "", within("the speech service", root));
		return seeded.thing.value as ServiceId;
	}, BACKGROUND_CONTEXT);

/** Sets `address` and `TOKEN` up as the owner does in Settings. */
export const setUp = async (server: TestServer, address: string) =>
	withService(server, await ownerOf(server), async (service, ctx) => {
		await service.setFields?.({ address }, ctx);
		await service.setToken?.({ token: TOKEN }, ctx);
	});
