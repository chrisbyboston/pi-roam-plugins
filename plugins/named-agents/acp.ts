import type { MachineProcess, MachineProcessOptions } from "@earendil-works/pi-roam/v1/worker/environments";

type Input = {
	start: (options: MachineProcessOptions) => Promise<MachineProcess>;
	cwd: string;
	prompt: string;
	signal: AbortSignal;
	sessionId?: string;
	onProgress?: (text: string) => void;
};

type Turn = { sessionId: string; answer: string; stopReason: string; activity: string[] };
type Packet = Record<string, unknown>;

function object(value: unknown): Packet {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Packet) : {};
}

function summary(value: unknown): string {
	return typeof value === "string" ? value.slice(0, 180).replace(/\s+/g, " ").trim() : "";
}

// One process, one outstanding client request at a time. Server request IDs are independent.
export async function runAgy(input: Input): Promise<Turn> {
	const { signal, cwd, prompt } = input;
	signal.throwIfAborted();
	const turn = Promise.withResolvers<Turn>();
	const decoder = new TextDecoder("utf-8", { fatal: true });
	const activity: string[] = [];
	const titles = new Map<string, string>();
	let process: MachineProcess | undefined;
	let done = false;
	let bytes = 0;
	let partial = "";
	let requestId = 0;
	let pending = "";
	let sessionId = input.sessionId;
	let answer = "";

	function fail(error: unknown) {
		if (done) return;
		done = true;
		turn.reject(error);
	}

	function send(packet: Packet) {
		if (!process) throw new Error("agy sent an unexpected message before initialization");
		process.write(`${JSON.stringify({ jsonrpc: "2.0", ...packet })}\n`);
	}

	function call(method: string, params: Packet) {
		pending = method;
		send({ id: ++requestId, method, params });
	}

	function progress(text: string) {
		activity.push(text);
		if (activity.length > 100) {
			// Keep denials visible even when a long tool run follows.
			const index = activity.findIndex((line) => !line.startsWith("Permission denied:"));
			activity.splice(Math.max(0, index), 1);
		}
		input.onProgress?.(text);
	}

	function sessionUpdate(update: Packet) {
		if (update.sessionUpdate === "agent_message_chunk") {
			const content = object(update.content);
			if (content.type !== "text" || typeof content.text !== "string") return;
			answer += content.text;
			if (answer.length > 1_000_000) throw new Error("agy answer too large");
		} else if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
			const id = summary(update.toolCallId);
			const title = summary(update.title) || titles.get(id) || summary(update.kind) || "Tool";
			if (id && titles.size < 100) titles.set(id, title);
			const status = summary(update.status);
			if (status === "completed" || status === "failed") titles.delete(id);
			if (status || update.sessionUpdate === "tool_call") progress(`${title}: ${status || "started"}`);
		}
	}

	function receive(packet: Packet) {
		const { method, id } = packet;
		if (packet.jsonrpc !== "2.0") throw new Error("Invalid agy ACP message");
		if (typeof method === "string") {
			const params = object(packet.params);
			if (method === "session/request_permission") {
				// Cancel rather than select an option: even a remembered rejection changes native permissions.
				if (id !== undefined) send({ id, result: { outcome: { outcome: "cancelled" } } });
				progress(`Permission denied: ${summary(object(params.toolCall).title) || "tool request"}`);
			} else if (id !== undefined) {
				send({ id, error: { code: -32601, message: "Method not supported" } });
			} else if (method === "session/update" && pending === "session/prompt" && params.sessionId === sessionId) {
				sessionUpdate(object(params.update));
			}
			return;
		}

		if (id !== requestId || !pending) throw new Error("Unexpected agy response ID");
		if (packet.error) throw new Error(`agy: ${summary(object(packet.error).message) || "ACP request failed"}`);
		const result = object(packet.result);
		if (pending === "initialize") {
			if (result.protocolVersion !== 1) throw new Error("Unsupported agy ACP version");
			const options = { cwd, mcpServers: [] };
			if (sessionId === undefined) call("session/new", options);
			else call("session/resume", { ...options, sessionId });
		} else if (pending === "session/new" || pending === "session/resume") {
			if (sessionId === undefined && typeof result.sessionId === "string") sessionId = result.sessionId;
			if (
				!sessionId ||
				sessionId.length > 512 ||
				(result.sessionId !== undefined && result.sessionId !== sessionId)
			) {
				throw new Error("Invalid agy session ID");
			}
			call("session/prompt", { sessionId, prompt: [{ type: "text", text: prompt }] });
		} else {
			const stopReason = summary(result.stopReason);
			if (!stopReason || !sessionId) throw new Error("Missing agy stop reason");
			done = true;
			turn.resolve({ sessionId, answer, stopReason, activity });
		}
	}

	function onStdout(chunk: Uint8Array) {
		if (done) return;
		try {
			bytes += chunk.byteLength;
			if (bytes > 8 * 1024 * 1024) throw new Error("agy output too large");
			const lines = decoder.decode(chunk, { stream: true }).split("\n");
			lines[0] = partial + lines[0];
			partial = lines.pop() ?? "";
			for (const line of lines) {
				if (done) break;
				if (line.trim()) receive(object(JSON.parse(line)));
			}
		} catch (error) {
			fail(error instanceof SyntaxError ? new Error("Invalid agy ACP JSON") : error);
		}
	}

	const abort = () => fail(signal.reason);
	signal.addEventListener("abort", abort, { once: true });
	const timeout = setTimeout(() => fail(new Error("agy timed out after 10 minutes")), 600_000);
	try {
		input
			.start({ argv: ["agy", "acp"], onStdout })
			.then((child) => {
				child.exited.then((code) => fail(new Error(`agy exited early (${code})`)), fail);
				// Machine start can complete after an abort or timeout.
				if (done) return child.close();
				process = child;
				call("initialize", { protocolVersion: 1, clientCapabilities: {} });
			})
			.catch(fail);
		return await turn.promise;
	} finally {
		clearTimeout(timeout);
		signal.removeEventListener("abort", abort);
		process?.close();
	}
}
