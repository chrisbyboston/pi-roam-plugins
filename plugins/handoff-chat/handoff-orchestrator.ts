// Pure orchestration helper for Handoff Chat, extracted so failure cleanup and error logging are unit-testable.

export type HandoffContext = {
	readonly cutoff: number | null;
	readonly transcriptText: string;
	readonly conversation?: string | undefined;
	readonly snippet?: string | undefined;
};

export type HandoffDeps<TSession> = {
	readContext(): Promise<HandoffContext>;
	createSession(): Promise<{ readonly session: TSession; readonly name: string }>;
	/** Optional hook called right after `createSession` succeeds, e.g. to persist a `summarizing` lineage row. */
	onCreated?(session: TSession, madeAs: string, context: HandoffContext): Promise<void>;
	/** Writes the summary into the new session, and answers the title its model gave it (`null`: none). */
	runHandoff(session: TSession, transcriptText: string): Promise<string | null>;
	/** Renames the new session unless someone renamed it since it was made as `madeAs`; answers the name it has then. */
	nameSession(session: TSession, title: string, madeAs: string): Promise<string>;
	/** Sets the new session to work on what the person asked for; left out: it waits for them. */
	startSession?(session: TSession): Promise<void>;
	/** Optional hook called once the session is summarized, named, and started. Never triggers session deletion on failure. */
	onReady?(session: TSession, name: string): Promise<void>;
	removeSession(session: TSession): Promise<void>;
	logError?(message: string, details: unknown): void;
};

/**
 * Orchestrate a handoff:
 * 1. Read & verify source context BEFORE creating any session (never leaks an orphan on bad cutoff).
 * 2. Create the new session workspace.
 * 3. Record `summarizing` lineage (if `onCreated` provided).
 * 4. Run handoff summarization + `main.reset(handoffText)` on the new session's worker.
 * 5. Name it by the summary's title (a failure is logged, and the name it was made with stays).
 * 6. Start it on what the person asked for, if they did.
 * 7. Mark lineage `ready` (if `onReady` provided). Because the session is already live/started by step 7,
 *    an `onReady` failure is logged and NEVER deletes the active session; reconciliation heals its status.
 * 8. On any error before step 7 completes, remove the partial session (and its lineage row)
 *    and log both primary and cleanup errors.
 */
export async function runHandoff<TSession>(
	deps: HandoffDeps<TSession>,
	meta: Record<string, unknown> = {},
): Promise<{ readonly session: TSession; readonly name: string }> {
	const log = deps.logError ?? ((message, details) => console.error(message, details));
	let createdSession: TSession | undefined;
	let committed = false;
	let name = "";
	try {
		const context = await deps.readContext();
		if (context.cutoff === null) {
			throw new Error("handoff-chat: could not resolve handoff point");
		}
		if (context.transcriptText.trim().length === 0) {
			throw new Error("handoff-chat: conversation has no text to hand off");
		}

		const made = await deps.createSession();
		createdSession = made.session;
		name = made.name;
		await deps.onCreated?.(createdSession, made.name, context);
		const title = await deps.runHandoff(createdSession, context.transcriptText);
		if (title !== null) {
			try {
				name = await deps.nameSession(createdSession, title, made.name);
			} catch (error) {
				log("[handoff-chat] naming failed, keeping the first name:", { ...meta, session: createdSession, error });
			}
		}
		await deps.startSession?.(createdSession);
		// The session now holds the summary and (if requested) the dispatched prompt: never roll it back.
		committed = true;
	} catch (error) {
		log("[handoff-chat] handoff failed:", { ...meta, error });
		if (createdSession !== undefined && !committed) {
			try {
				await deps.removeSession(createdSession);
			} catch (cleanupError) {
				log("[handoff-chat] cleanup failed for partial session:", {
					...meta,
					session: createdSession,
					cleanupError,
				});
			}
		}
		throw error;
	}

	if (deps.onReady !== undefined) {
		try {
			await deps.onReady(createdSession, name);
		} catch (error) {
			log("[handoff-chat] marking sidequest ready failed (session preserved):", {
				...meta,
				session: createdSession,
				error,
			});
		}
	}
	return { session: createdSession, name };
}
