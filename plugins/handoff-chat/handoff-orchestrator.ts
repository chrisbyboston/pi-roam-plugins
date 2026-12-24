// Pure orchestration helper for Handoff Chat, extracted so failure cleanup and error logging are unit-testable.

export type HandoffContext = {
	readonly cutoff: number | null;
	readonly transcriptText: string;
};

export type HandoffDeps<TSession> = {
	readContext(): Promise<HandoffContext>;
	createSession(): Promise<{ readonly session: TSession; readonly name: string }>;
	runHandoff(session: TSession, transcriptText: string): Promise<void>;
	removeSession(session: TSession): Promise<void>;
	logError?(message: string, details: unknown): void;
};

/**
 * Orchestrate a handoff:
 * 1. Read & verify source context BEFORE creating any session (never leaks an orphan on bad cutoff).
 * 2. Create the new session workspace.
 * 3. Run handoff summarization + `main.reset(handoffText)` on the new session's worker.
 * 4. On any error after session creation, remove the partial session and log both primary and cleanup errors.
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
		await deps.runHandoff(createdSession, context.transcriptText);
		return made;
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
