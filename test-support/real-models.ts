// The real models tests and evals run on: those of the providers signed in to this machine's own Pi. A test's Pi gets
// the same provider with a stand-in key and an address in this process, which passes each request on to the
// `model-relay` plugin over the Pi's private socket; that sends it. No key or token comes here.

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { type Context, until, Workspace, withTicks } from "@earendil-works/pi-roam/v1";
import { type ModelId, type ProviderId, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { type TestServer, within } from "@earendil-works/pi-roam/v1/testing";
import { RELAY_COMMAND, type RelayAnswer, type RelayRequest } from "../plugins/model-relay/contract.ts";
import { standInKey } from "../plugins/model-relay/forward.ts";

/** Must be `"1"` to import or call live model providers (`scripts/eval`, `scripts/eval-handoff`). */
const LIVE_MODELS_ENV = "PI_ROAM_ALLOW_LIVE_MODELS";

/** Refuses live model provider access unless explicitly opted in for evals. */
function assertLiveModelsAllowed(where: string): void {
	if (process.env[LIVE_MODELS_ENV] === "1") return;
	throw new Error(
		`Live model providers are disabled (${where}): deterministic tests may not reach a live provider. ` +
			`Use test-support/stand-in-provider.ts or test-support/stand-in-model.ts, or run live evals with \`npm run eval\` (${LIVE_MODELS_ENV}=1).`,
	);
}

assertLiveModelsAllowed("imported test-support/real-models.ts");

/** What `scripts/check` runs on: real, cheap and fast. `PLUGINS_MODEL=<provider>/<model>[:<thinking>]` picks another. */
export const MODEL = process.env.PLUGINS_MODEL ?? "anthropic/claude-haiku-5-5:low";

const THINKING = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** The parts of a model's name, `<provider>/<model>[:<thinking>]` (`low` without). */
export function parsedModel(name: string) {
	const [, provider, model, level = "low"] = /^([^/]+)\/([^:]+)(?::(.+))?$/.exec(name) ?? [];
	const thinking = THINKING.find((known) => known === level);
	if (provider === undefined || model === undefined || thinking === undefined)
		throw new Error(`"${name}" names no model: <provider>/<model>[:<thinking>]`);
	return { provider, model: model as ModelId, thinking };
}

let socketPath: Promise<string> | undefined;

/** Asks the relay in this machine's Pi. */
async function relay(request: RelayRequest): Promise<RelayAnswer> {
	assertLiveModelsAllowed("called relay()");
	socketPath ??= promisify(execFile)("pi-roam", ["paths", "--json"]).then(({ stdout }) =>
		join(JSON.parse(stdout).data, "server.sock"),
	);
	const path = await socketPath;
	const line = await new Promise<string>((resolve, reject) => {
		const socket = connect(path, () =>
			socket.write(`${JSON.stringify({ kind: "command", name: RELAY_COMMAND, args: request })}\n`),
		);
		let text = "";
		socket.setEncoding("utf8");
		socket.on("data", (chunk) => {
			text += chunk;
		});
		socket.on("end", () => resolve(text));
		socket.on("error", (error) =>
			reject(new Error(`real models need this machine's Pi running (pi-roam): ${error.message}`)),
		);
	});
	const answer = JSON.parse(line) as { kind: string; value?: RelayAnswer; error?: string };
	if (answer.kind === "unknown")
		throw new Error("real models need the model-relay plugin: pi-roam plugin install plugins/model-relay");
	if (answer.kind !== "answer") throw new Error(`the relay failed: ${answer.error ?? answer.kind}`);
	return answer.value!;
}

/** An address in this process whose requests go to the relay: `/<secret>/<provider>/<path>`. */
async function relayAddress() {
	// Other users of the machine reach a local port: only who knows the path gets through.
	const secret = randomUUID();
	const handle = async (request: IncomingMessage, response: ServerResponse) => {
		const [, given, provider, path] = /^\/([^/]+)\/([^/]+)(\/.*)$/.exec(request.url ?? "") ?? [];
		if (given !== secret || provider === undefined || path === undefined || request.method !== "POST") {
			response.writeHead(404).end();
			return;
		}
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(chunk as Buffer);
		const headers = Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name, String(value)]));
		const answer = await relay({
			kind: "send",
			provider,
			path,
			headers,
			body: Buffer.concat(chunks).toString("base64"),
		});
		if (answer.kind === "sent") response.writeHead(answer.status, answer.headers).end(answer.body);
		else
			response
				.writeHead(400)
				.end(
					JSON.stringify({ error: { message: answer.kind === "refused" ? answer.why : `no ${provider} login` } }),
				);
	};
	const server = createServer((request, response) => {
		handle(request, response).catch((error: unknown) =>
			response.writeHead(502).end(JSON.stringify({ error: { message: String(error) } })),
		);
	});
	// Codex tries a WebSocket first, then sends the request plainly.
	server.on("upgrade", (_request, socket) => socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n"));
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	server.unref();
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}/${secret}`;
}

let address: Promise<string> | undefined;

/** Gives `server` the providers of `names`, and answers each of those models as a session's choice, in order. */
export async function realModels(server: TestServer, names: readonly string[], context: Context) {
	assertLiveModelsAllowed("called realModels()");
	const wanted = names.map(parsedModel);
	const providers: Record<string, { apiKey: string; baseUrl: string }> = {};
	for (const provider of new Set(wanted.map((one) => one.provider))) {
		const login = await relay({ kind: "login", provider });
		if (login.kind !== "login" || login.working !== "yes")
			throw new Error(`this machine's Pi has no working ${provider} login`);
		address ??= relayAddress();
		providers[provider] = { apiKey: standInKey(provider, login.method), baseUrl: `${await address}/${provider}` };
	}
	await writeFile(join(server.dataDir, "models.json"), JSON.stringify({ providers }));
	return server.host.root(async (root) => {
		const workspace = (await root.get(Workspace, { workspace: "" as never })).info.value.workspace;
		const offered = await root.get(SessionModels, { workspace, agents: "new" });
		await until(
			offered.providers,
			(ids) => ids.length >= Object.keys(providers).length,
			within("relayed model providers to appear", root),
		);
		await until(offered.complete, (complete) => complete, within("relayed model catalog to load", root));
		const rows = await withTicks(offered, "worker")!.list({}, root);
		return wanted.map(({ model, thinking }) => {
			const row = rows.find(({ models }) => models.some((one) => one.model === model));
			if (row === undefined)
				throw new Error(
					`no provider offers ${model}: ${JSON.stringify(rows.map(({ name, models }) => [name, models.map((one) => one.model)]))}`,
				);
			return { provider: row.provider as ProviderId, model, thinking };
		});
	}, context);
}
