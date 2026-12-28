// The worker serves live inspector reads and locates the stored record for Evaluate.

import { access } from "node:fs/promises";
// machine-paths: this worker's own data folder, on the server's machine (never a machine's path).
import { join } from "node:path";
import {
	type Admission,
	type Admit,
	allow,
	constant,
	defineFacet,
	deny,
	invalid,
	type PiRoamPrincipal,
	until,
} from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import { WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { EvalWorker } from "./contract.ts";
import { serveInspectWorker } from "./inspect-worker.ts";

const SERVER: Admission<Record<string, never>> = allow({});
const NOT_SERVER: Admission<never> = deny("session-eval: worker endpoint takes server only");

const serverOnly: Admit<typeof EvalWorker, PiRoamPrincipal> = (_params, principal) =>
	constant(principal.kind === "server" ? SERVER : NOT_SERVER);

export default defineFacet((host) => {
	serveInspectWorker(host);
	host.serve(
		EvalWorker,
		(_params, _principal, _admitted, self) => {
			const runtime = self.registry(WorkerRuntime);
			const harness = self.registry(SessionHarness);
			const settings = self.registry(SessionSettings);
			return {
				locate: async ({ conversation: asked }, ctx) => {
					const opened = (await until(harness, (value) => value !== undefined, ctx))!;
					let conversation = asked;
					if (conversation === undefined) {
						const known = await until(settings, (value) => value !== undefined, ctx);
						if (known === null || known === undefined || !known.known)
							throw invalid("args", "session-eval: no session settings here");
						conversation = known.main;
					}
					const found = await opened.durable.conversation(conversationId(conversation), ctx);
					if (found === undefined) throw invalid("args", `session-eval: no conversation ${conversation} here`);
					const newest = (await found.entries({ order: "descending" }, 1, undefined, ctx)).items[0];
					if (newest === undefined) throw invalid("args", "session-eval: nothing to evaluate yet");
					// The file's name is the base's own: said here if an update changes it, not by a puzzled evaluator.
					const store = join(runtime.value.dir, "store.sqlite");
					await access(store);
					return { store, conversation, newest: newest.id };
				},
			};
		},
		{ admit: serverOnly },
	);
});
