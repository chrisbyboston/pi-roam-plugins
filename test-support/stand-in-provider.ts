// A stand-in model provider for chats that need an answer but no thought.

import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { TestServer } from "@earendil-works/pi-roam/v1/testing";

/** A model provider in the server's models.json whose one model, `mock-model`, answers everything with `answer`. */
export async function standInProvider(answer: string) {
	const asked: string[] = [];
	const service = createServer(async (request, response) => {
		let body = "";
		for await (const part of request) body += part;
		asked.push(body);
		const chunk = {
			id: "1",
			object: "chat.completion.chunk",
			choices: [{ index: 0, delta: { role: "assistant", content: answer }, finish_reason: "stop" }],
		};
		response.writeHead(200, { "content-type": "text/event-stream" });
		response.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
	});
	await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
	const baseUrl = `http://127.0.0.1:${(service.address() as AddressInfo).port}/v1`;
	return {
		asked,
		addTo: (server: TestServer) =>
			writeFile(
				join(server.dataDir, "models.json"),
				JSON.stringify({
					providers: {
						mock: {
							baseUrl,
							api: "openai-completions",
							apiKey: "none",
							models: [{ id: "mock-model", input: ["text"] }],
						},
					},
				}),
			),
		close: () => service.close(),
	};
}
