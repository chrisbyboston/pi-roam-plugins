// Promote: a sidequest becomes a chat of its own, renamed or placed elsewhere as the person likes. It keeps the link to
// the answer it started from, and no longer goes when that chat is archived or deleted.

import { Button, IconButton, Input, Popover, Tooltip } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, type SessionId, type WorkspaceId, withCancel } from "@earendil-works/pi-roam/v1";
import { ArrowUpwardIcon, useAction, useHeld, useMessages, useNarrowViewport } from "@earendil-works/pi-roam/v1/web";
import { type FormEvent, useEffect, useState } from "react";
import { type DestinationRow, type SidequestRow, SidequestView } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./sidequest.module.css";

const EMPTY_PARAMS = {};
const NO_READ = [] as const;

export function PromoteButton({
	session,
	currentName,
	currentWorkspace,
	onPromoted,
}: {
	readonly session: SessionId;
	readonly currentName: string;
	readonly currentWorkspace: WorkspaceId;
	readonly onPromoted?: (row: SidequestRow) => void;
}) {
	const { t } = useMessages(messages);
	const narrow = useNarrowViewport();
	const hold = useHeld(SidequestView, EMPTY_PARAMS, NO_READ);
	const service = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(service);
	const [open, setOpen] = useState(false);
	const [name, setName] = useState(currentName);
	const [workspace, setWorkspace] = useState<WorkspaceId>(currentWorkspace);
	const [destinations, setDestinations] = useState<readonly DestinationRow[]>([]);

	useEffect(() => {
		if (!open || service === undefined) return;
		setName(currentName);
		setWorkspace(currentWorkspace);
		let cancelled = false;
		const { context, cancel } = withCancel(BACKGROUND_CONTEXT);
		service.plain
			.destinations({}, context)
			.then((rows) => {
				if (!cancelled) setDestinations(rows);
			})
			.catch((error) => {
				if (!cancelled && !context.abortSignal?.aborted) {
					console.error("[handoff-chat] failed to load promote destinations:", error);
				}
			});
		return () => {
			cancelled = true;
			cancel();
		};
	}, [open, service, currentName, currentWorkspace]);

	if (service === undefined) return null;

	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (action.pending) return;
		const trimmed = name.trim();
		void action.run(async (ctx) => {
			const res = await service.plain.promote(
				{
					session,
					workspace,
					...(trimmed.length > 0 && trimmed !== currentName ? { name: trimmed } : {}),
				},
				ctx,
			);
			setOpen(false);
			onPromoted?.(res.sidequest);
		});
	};

	return (
		<Popover.Root onOpenChange={setOpen} open={open}>
			<Tooltip.Root disabled={narrow || open}>
				<Tooltip.Trigger
					render={
						<Popover.Trigger
							render={
								<IconButton
									aria-label={t("promoteTitle")}
									data-sidequest-promote=""
									density="compact"
									hierarchy="tertiary"
								>
									<ArrowUpwardIcon />
								</IconButton>
							}
						/>
					}
				/>
				<Tooltip.Portal>
					<Tooltip.Positioner>
						<Tooltip.Popup>{t("promoteTitle")}</Tooltip.Popup>
					</Tooltip.Positioner>
				</Tooltip.Portal>
			</Tooltip.Root>
			<Popover.Portal>
				<Popover.Positioner align="end" side="bottom" sideOffset={4}>
					<Popover.Popup
						aria-label={t("promoteTitle")}
						className={styles.popover}
						data-sidequest-promote-popover=""
					>
						<form className={styles.promoteForm} onSubmit={submit}>
							{/* biome-ignore lint/a11y/noLabelWithoutControl: Input renders the input this label holds. */}
							<label className={styles.field}>
								{t("promoteName")}
								<Input
									autoFocus
									data-sidequest-promote-name=""
									disabled={action.pending}
									onValueChange={(value: string) => setName(value)}
									value={name}
								/>
							</label>
							<label className={styles.field}>
								{t("promotePlace")}
								<select
									className={styles.select}
									data-sidequest-promote-dest=""
									disabled={action.pending || destinations.length === 0}
									onChange={(event) => setWorkspace(event.target.value as WorkspaceId)}
									value={workspace}
								>
									{destinations.map((dest) => (
										<option key={dest.workspace} value={dest.workspace}>
											{`${"\u2003".repeat(dest.depth)}${dest.name}`}
										</option>
									))}
								</select>
							</label>
							<span className={styles.explain}>{t("promoteExplain")}</span>
							{action.error === undefined ? null : (
								<span className={styles.errorText} role="alert">
									{action.error}
								</span>
							)}
							<div className={styles.promoteActions}>
								<Button
									density="compact"
									disabled={action.pending}
									hierarchy="tertiary"
									onClick={() => setOpen(false)}
									type="button"
								>
									{t("cancel")}
								</Button>
								<Button
									data-sidequest-promote-submit=""
									density="compact"
									disabled={action.pending}
									pending={action.pending}
									type="submit"
								>
									{t("promoteSubmit")}
								</Button>
							</div>
						</form>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}
