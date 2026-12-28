// Node-side bridge for notice.test.tsx: configures the stand-in worker on the case's real test server.

import { BACKGROUND_CONTEXT, type SessionId } from "@earendil-works/pi-roam/v1";
import { caseServer } from "@earendil-works/pi-roam/v1/testing";
import type { RunningCommand } from "../contract.ts";
import { type RecordedCall, type StandInConfig, StandInControl } from "./notice-stand-in-contract.ts";

async function control() {
	return caseServer().host.get(StandInControl, {}, BACKGROUND_CONTEXT);
}

export async function configureStandIn(config: StandInConfig): Promise<void> {
	const ref = await control();
	try {
		await ref.configure(config, BACKGROUND_CONTEXT);
	} finally {
		ref.release();
	}
}

export async function setStandInCommands(session: SessionId, commands: readonly RunningCommand[]): Promise<void> {
	const ref = await control();
	try {
		await ref.setCommands({ session, commands: [...commands] }, BACKGROUND_CONTEXT);
	} finally {
		ref.release();
	}
}

export async function setStandInTicks(
	session: SessionId,
	ticks: {
		readonly commandsTicks?: readonly ("read" | "stop")[];
		readonly conversationTicks?: readonly ("read" | "send" | "stop" | "configure")[];
	},
): Promise<void> {
	const ref = await control();
	try {
		await ref.setTicks(
			{
				session,
				...(ticks.commandsTicks === undefined ? {} : { commandsTicks: [...ticks.commandsTicks] }),
				...(ticks.conversationTicks === undefined ? {} : { conversationTicks: [...ticks.conversationTicks] }),
			},
			BACKGROUND_CONTEXT,
		);
	} finally {
		ref.release();
	}
}

export async function standInCalls(session: SessionId): Promise<readonly RecordedCall[]> {
	const ref = await control();
	try {
		return await ref.calls({ session }, BACKGROUND_CONTEXT);
	} finally {
		ref.release();
	}
}

export async function resetStandIn(session: SessionId): Promise<void> {
	const ref = await control();
	try {
		await ref.reset({ session }, BACKGROUND_CONTEXT);
	} finally {
		ref.release();
	}
}
