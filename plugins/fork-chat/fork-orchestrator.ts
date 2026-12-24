// Pure fork orchestration helper with explicit error logging and guaranteed cleanup testing boundary.

import type { EntryId } from "@earendil-works/pi-durable";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ForkEntry, IdPair } from "./contract.ts";

export type ReadPageOutput = {
	readonly cutoff: EntryId | null;
	readonly entries: readonly ForkEntry[];
	readonly lastId: EntryId | null;
	readonly done: boolean;
};

export type ForkOrchestratorDeps = {
	readFirstPage(): Promise<ReadPageOutput>;
	readNextPage(cutoff: EntryId, after: EntryId): Promise<ReadPageOutput>;
	createSession(): Promise<{ readonly session: SessionId; readonly name: string }>;
	seedPage(session: SessionId, entries: readonly ForkEntry[], idMap: readonly IdPair[]): Promise<readonly IdPair[]>;
	removeSession(session: SessionId): Promise<void>;
	logError(message: string, details: Record<string, unknown>): void;
	invalidCutoffError(): Error;
};

/**
 * Execute a fork safely:
 * 1. Read and validate the first page (and cutoff) BEFORE creating any session.
 * 2. Create the new session.
 * 3. Copy all pages sequentially, carrying forward the remapped `idMap`.
 * 4. If anything fails after session creation, attempt `removeSession` and ALWAYS log
 *    both any cleanup failure and the primary error before rethrowing the primary error.
 */
export async function runFork(
	deps: ForkOrchestratorDeps,
	context: Record<string, unknown>,
): Promise<{ readonly session: SessionId; readonly name: string }> {
	let newSession: SessionId | undefined;
	try {
		const first = await deps.readFirstPage();
		if (first.cutoff === null) {
			throw deps.invalidCutoffError();
		}

		const created = await deps.createSession();
		newSession = created.session;

		let idMap: IdPair[] = [];
		let page = first;
		while (true) {
			if (page.entries.length > 0) {
				const added = await deps.seedPage(newSession, page.entries, idMap);
				idMap = [...idMap, ...added];
			}
			if (page.done || page.lastId === null) break;
			page = await deps.readNextPage(first.cutoff, page.lastId);
		}

		return { session: newSession, name: created.name };
	} catch (error) {
		if (newSession !== undefined) {
			try {
				await deps.removeSession(newSession);
			} catch (cleanupError) {
				deps.logError("[fork-chat] cleanup failed for partial session", {
					...context,
					newSession,
					cleanupError,
				});
			}
		}
		deps.logError("[fork-chat] fork failed", { ...context, newSession, error });
		throw error;
	}
}
