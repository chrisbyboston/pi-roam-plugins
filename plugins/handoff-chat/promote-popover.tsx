// Compact popover to promote a sidequest into a standalone chat (optional rename + destination workspace).
// Promotion keeps the origin lineage link read-only while freeing the chat from its parent's archive/delete cascade.

import { Button, IconButton, Input, Popover, Tooltip } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, type SessionId, withCancel, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { MoveUpIcon, useAction, useHeld, useNarrowViewport } from "@earendil-works/pi-roam/v1/web";
import { type FormEvent, useEffect, useState } from "react";
import { type SidequestRow, SidequestView } from "./contract.ts";
import styles from "./sidequest.module.css";

const EMPTY_PARAMS = {};
const NO_READ = [] as const;

type Destination = {
	readonly workspace: WorkspaceId;
	readonly name: string;
	readonly kind: string;
	readonly isRoot: boolean;
	readonly depth: number;
};

export function PromoteButton({
	session,
	currentName,
	currentWorkspace,
	onPromoted,
	label = "Promote",
}: {
	readonly session: SessionId;
	readonly currentName: string;
	readonly currentWorkspace: WorkspaceId;
	readonly onPromoted?: (row: SidequestRow) => void;
	readonly label?: string;
}) {
	const narrow = useNarrowViewport();
	const hold = useHeld(SidequestView, EMPTY_PARAMS, NO_READ);
	const service = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(service);
	const [open, setOpen] = useState(false);
	const [name, setName] = useState(currentName);
	const [workspace, setWorkspace] = useState<WorkspaceId>(currentWorkspace);
	const [destinations, setDestinations] = useState<readonly Destination[]>([]);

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
								<IconButton aria-label={label} data-sidequest-promote="" density="compact" hierarchy="tertiary">
									<MoveUpIcon />
								</IconButton>
							}
						/>
					}
				/>
				<Tooltip.Portal>
					<Tooltip.Positioner>
						<Tooltip.Popup>Promote to standalone chat</Tooltip.Popup>
					</Tooltip.Positioner>
				</Tooltip.Portal>
			</Tooltip.Root>
			<Popover.Portal>
				<Popover.Positioner align="end" side="bottom" sideOffset={4}>
					<Popover.Popup aria-label="Promote sidequest" className={styles.popover} data-sidequest-promote-popover="">
						<form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
							<label className={styles.caption} htmlFor={`promote-name-${session}`}>
								Chat name
							</label>
							<Input
								autoFocus
								data-sidequest-promote-name=""
								disabled={action.pending}
								id={`promote-name-${session}`}
								onValueChange={(value: string) => setName(value)}
								value={name}
							/>
							<label className={styles.caption} htmlFor={`promote-dest-${session}`}>
								Place in
							</label>
							<select
								className={styles.select}
								data-sidequest-promote-dest=""
								disabled={action.pending || destinations.length === 0}
								id={`promote-dest-${session}`}
								onChange={(event) => setWorkspace(event.target.value as WorkspaceId)}
								value={workspace}
							>
								{destinations.length === 0 ? (
									<option value={currentWorkspace}>Current workspace</option>
								) : (
									destinations.map((dest) => (
										<option key={dest.workspace} value={dest.workspace}>
											{`${"  ".repeat(dest.depth)}${dest.name}`}
										</option>
									))
								)}
							</select>
							<span className={styles.quiet}>
								Moves out of the sidequest tree and keeps its origin link read-only.
							</span>
							{action.error !== undefined ? (
								<span className={styles.errorText} role="alert">
									{action.error}
								</span>
							) : null}
							<div className={styles.popoverActions}>
								<Button
									density="compact"
									disabled={action.pending}
									hierarchy="tertiary"
									onClick={() => setOpen(false)}
									type="button"
								>
									Cancel
								</Button>
								<Button
									data-sidequest-promote-submit=""
									density="compact"
									disabled={action.pending}
									pending={action.pending}
									type="submit"
								>
									Promote
								</Button>
							</div>
						</form>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}
