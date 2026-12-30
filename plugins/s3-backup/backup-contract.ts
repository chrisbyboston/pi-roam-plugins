// Pi's backup plugin's own names this plugin joins, copied from its `targets.ts` and `device.ts` in Pi Roam 1.12.0, which
// exports neither: its registry of target types, made for other plugins to contribute to ("it moves to the plugin's
// `contract.server.ts` with the first other plugin that contributes one"), and this Pi's device id. Chord binds both by
// name, version and shape, never by object, so a copy is the same one until Pi changes it. Import them from
// `@earendil-works/pi-roam/v1/server/backup` once they are there.

import {
	type Context,
	type MessageData,
	plugin,
	type Schema,
	type SessionId,
	str,
	type TableItem,
} from "@earendil-works/pi-roam/v1";
import type { SessionSyncStore } from "@earendil-works/pi-roam/v1/server";

const backupPlugin = plugin("pi.backup");

export type OpenTarget = {
	readonly remote: SessionSyncStore;
	readonly device: string;
	deleteSession(session: SessionId, context: Context): Promise<void>;
	close(context: Context): Promise<void>;
};

export type Opened =
	| { readonly kind: "open"; readonly target: OpenTarget; readonly settings: unknown }
	| { readonly kind: "unreachable"; readonly message: MessageData }
	| { readonly kind: "invalid"; readonly message: MessageData };

export type BackupTargetType = {
	readonly type: string;
	readonly label: MessageData;
	readonly settings: Schema;
	open(settings: unknown, context: Context): Promise<Opened>;
	samePlace(a: unknown, b: unknown): boolean;
};

export const BackupTargets = backupPlugin.registry<BackupTargetType, ReadonlyMap<string, TableItem<BackupTargetType>>>(
	"targets",
	{ version: 1 },
);

export const BackupDevice = backupPlugin.local("device", { version: 1, params: {}, members: { device: str() } });
