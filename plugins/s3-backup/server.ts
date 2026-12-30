// Contributes the S3 target type to Pi's backup, and backs archived sessions up to it.

import { join } from "node:path";
import {
	type Context,
	contribute,
	defineFacet,
	PI_WORKSPACE,
	reportError,
	sleep,
	until,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { BackupKind } from "@earendil-works/pi-roam/v1/backup";
import { effectsOpen, OneThing, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { ArchivedSessions } from "./archived.ts";
import { BackupDevice, BackupTargets } from "./backup-contract.ts";
import { s3BackupPlugin } from "./plugin.ts";
import { type S3Settings, s3Target } from "./s3-target.ts";

/** How often archived sessions are looked through for what isn't backed up. */
const EVERY_MS = 10 * 60_000;

export default defineFacet((host) => {
	contribute(host, s3BackupPlugin.id("target"), (self) => {
		const device = self.get(BackupDevice, {});
		const things = self.get(Things, {});
		const backup = self.get(OneThing, { kind: BackupKind.name });
		const runtime = self.registry(ServerRuntime);
		/** Closed while a lock from the config files is being applied to the backup: Pi's own uploads stop then too. */
		const open = effectsOpen(self, BackupKind.name);
		const { type, place } = s3Target(() => device.device.value);
		self.contribute(BackupTargets, type);

		self.onLive(async (ctx) => {
			const archived = async (sessions: readonly string[], context: Context) => {
				// A session's folder is named by its id, which is its workspace's.
				const lines = await things.archivedOf({ workspaces: sessions as WorkspaceId[] }, context);
				return new Set<string>(lines.filter((line) => line.archived).map((line) => line.workspace));
			};
			const { dataDir, host: server } = runtime.value;
			const sessions = new ArchivedSessions(join(dataDir, "workers"), archived);
			const failed = (session: string, error: unknown) =>
				reportError(`s3-backup: archived session ${session}`, error, ctx);
			/** Waits until the Pi is backed up to S3, then backs up what is archived for as long as it stays so. */
			const upload = async () => {
				const thing = await until(backup.thing, (id) => id !== "", ctx);
				// Whether and where the Pi is backed up is told to people only: read as its owner.
				const person = await things.owner({}, ctx);
				await server.root(
					async (root) => {
						const held = await root.get(BackupKind.contract, { workspace: PI_WORKSPACE, thing });
						const { enabled, target } = withTicks(held, "manage")!;
						await until(enabled, (on) => on, root);
						const chosen = (await until(target, (now) => now?.type === "s3", root))!;
						const active = () => open.value && enabled.value && target.value?.target === chosen.target;
						await sessions.upload(await place(chosen.settings as S3Settings, root), active, failed, root);
					},
					ctx,
					{ principal: { kind: "person", person, name: "" } },
				);
			};
			for (;;) {
				await upload().catch((error) => {
					ctx.abortSignal?.throwIfAborted();
					reportError("s3-backup: archived sessions", error, ctx);
				});
				await sleep(EVERY_MS, ctx);
			}
		});
	});
});
