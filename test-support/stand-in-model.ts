// A stand-in for the model a plugin asks from the server: it answers with `model.answer`, and keeps what it was asked.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

/** The plugin that sends the test model provider's requests here. */
export const STAND_IN_MODEL = join(import.meta.dirname, "model-fixture");

export async function standInModel() {
	const model = {
		asked: [] as string[],
		/** What it answers a request with; `undefined`: it fails. */
		answer: (_asked: string): string | undefined | Promise<string | undefined> => undefined,
	};
	const service = createServer(async (request, response) => {
		let asked = "";
		for await (const chunk of request) asked += chunk;
		model.asked.push(asked);
		const answer = await model.answer(asked);
		response.writeHead(answer === undefined ? 529 : 200).end(answer);
	});
	await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
	process.env.MODEL_STAND_IN = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
	return Object.assign(model, {
		close: async () => {
			delete process.env.MODEL_STAND_IN;
			await new Promise<void>((resolve) => void service.close(() => resolve()));
		},
	});
}
