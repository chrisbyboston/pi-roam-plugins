// Run in a trusted Dispatch application with @dispatch/runner installed. Output goes to a local file, not the plugin bundle.

import { access } from "node:fs/promises";
import { join, resolve } from "node:path";

const [rootArg, id] = process.argv.slice(2);
if (!rootArg || !id || !/^[a-z0-9_-]+$/.test(id)) throw new Error("Usage: node export-agent.mjs ROOT AGENT_ID");
const root = resolve(rootArg);
try {
	await access(join(root, "agents", id, "agent.ts"));
	throw new Error("This prototype supports Markdown roles only, not agent.ts capabilities.");
} catch (err) {
	if (err.code !== "ENOENT") throw err;
}
const { loadAgent } = await import(process.env.DISPATCH_RUNNER ?? "@dispatch/runner");
const agent = await loadAgent(root, id);
if (agent.mcp?.length || agent.environment || agent.progressNotes)
	throw new Error("Host requirements need an explicit adapter. Not exported.");
const { provider, id: model, thinking } = agent.model;
console.log(
	JSON.stringify(
		{
			id,
			description: agent.description,
			provider,
			model,
			thinking,
			instructions: agent.instructions,
			revision: agent.fingerprint,
		},
		null,
		2,
	),
);
