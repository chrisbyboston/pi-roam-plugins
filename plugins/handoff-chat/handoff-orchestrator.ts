// Pure orchestration helper for Handoff Chat, extracted so failure cleanup and error logging are unit-testable.

export type HandoffContext = {
	readonly cutoff: number | null;
	readonly transcriptText: string;
};

export type HandoffDeps<TSession> = {
	readContext(): Promise<HandoffContext>;
	createSession(): Promise<{ readonly session: TSession; readonly name: string }>;
	/** Writes the summary into the new session, and answers the title its model gave it (`null`: none). */
	runHandoff(session: TSession, transcriptText: string): Promise<string | null>;
	/** Renames the new session unless someone renamed it since it was made as `madeAs`; answers the name it has then. */
	nameSession(session: TSession, title: string, madeAs: string): Promise<string>;
	/** Sets the new session to work on what the person asked for; left out: it waits for them. */
	startSession?(session: TSession): Promise<void>;
	removeSession(session: TSession): Promise<void>;
	logError?(message: string, details: unknown): void;
};

/**
 * Orchestrate a handoff:
 * 1. Read & verify source context BEFORE creating any session (never leaks an orphan on bad cutoff).
 * 2. Create the new session workspace.
 * 3. Run handoff summarization + `main.reset(handoffText)` on the new session's worker.
 * 4. Name it by the summary's title (a failure is logged, and the name it was made with stays).
 * 5. Start it on what the person asked for, if they did.
 * 6. On any other error after session creation, remove the partial session and log both primary and cleanup errors.
 */
export async function runHandoff<TSession>(
	deps: HandoffDeps<TSession>,
	meta: Record<string, unknown> = {},
): Promise<{ readonly session: TSession; readonly name: string }> {
	const log = deps.logError ?? ((message, details) => console.error(message, details));
	let createdSession: TSession | undefined;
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
		const title = await deps.runHandoff(createdSession, context.transcriptText);
		let name = made.name;
		if (title !== null) {
			try {
				name = await deps.nameSession(createdSession, title, made.name);
			} catch (error) {
				log("[handoff-chat] naming failed, keeping the first name:", { ...meta, session: createdSession, error });
			}
		}
		await deps.startSession?.(createdSession);
		return { session: made.session, name };
	} catch (error) {
		log("[handoff-chat] handoff failed:", { ...meta, error });
		if (createdSession !== undefined) {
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
}
