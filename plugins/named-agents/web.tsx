import { Button, Popover } from "@earendil-works/elanor-react";
import { checkValue, defineFacet, Pi, Translations, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { CodingApp, Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	AutoAwesomeIcon,
	ErrorLine,
	thingPage,
	useAction,
	useLinks,
	useMakeIn,
	useThings,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { useNearestDefaults } from "@earendil-works/pi-roam/v1/web/sessions";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useState } from "react";
import { messages, Profile, SelectionKind } from "./contract.ts";
import { opie } from "./opie.generated.ts";
import styles from "./picker.module.css";
import { named } from "./plugin.ts";

export default defineFacet((_host, self) => {
	thingPage(self, SelectionKind, {
		title: messages.message("title"),
		icon: AutoAwesomeIcon,
		views: [],
		configuration: true,
	});
	composerPart(self, { slot: "below", part: named.id("launch"), component: Launcher });
	self.contribute(Translations, messages.translations);
});

function Launcher({ where }: ComposerButtonProps) {
	if (where.session) return <Badge workspace={where.session} />;
	return <Start key={where.workspace} workspace={where.workspace} />;
}
function Badge({ workspace }: { workspace: WorkspaceId }) {
	const list = useThings(workspace, { kind: SelectionKind, from: "here" });
	const item = list.kind === "ready" ? list.rows.find((r) => r.available) : undefined;
	return item ? (
		<span className={styles.badge} data-named-badge="">
			{item.name}
		</span>
	) : null;
}
function Start({ workspace }: { workspace: WorkspaceId }) {
	const here = useWorkspace(workspace, ["info"]);
	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	if (here.kind !== "ready" || !here.held.can.make) return null;
	const kind = here.held.data.info.kind;
	if (kind !== Pi.name && kind !== Project.name) return null;
	return (
		<Popover.Root
			open={open}
			onOpenChange={(v) => {
				if (!busy) setOpen(v);
			}}
		>
			<Popover.Trigger
				render={
					<Button
						type="button"
						data-named-launch=""
						hierarchy="tertiary"
						density="compact"
						iconStart={<AutoAwesomeIcon />}
					>
						New chat with Opie
					</Button>
				}
			/>
			<Popover.Portal>
				<Popover.Positioner side="top" sideOffset={6}>
					<Popover.Popup aria-label="Named agents" className={styles.panel}>
						<Picker workspace={workspace} setBusy={setBusy} />
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

function Picker({ workspace, setBusy }: { workspace: WorkspaceId; setBusy: (v: boolean) => void }) {
	const [profile, setProfile] = useState<Profile>(opie);
	const [agy, setAgy] = useState(true);
	const [issue, setIssue] = useState<string>();
	const [binding, setBinding] = useState("");
	const here = useWorkspace(workspace, ["info"]);
	const make = here.kind === "ready" ? here.held.can.make : undefined;
	const defaults = useNearestDefaults(workspace);
	const models = useSessionModels(workspace, "new");
	const links = useLinks();
	const makeIn = useMakeIn();
	const action = useAction();
	const matches = (models.kind === "ready" ? models.rows : []).flatMap((row) =>
		row.models
			.filter((m) => m.model === profile.model && m.thinkingLevels.includes(profile.thinking))
			.map((m) => ({ row, m })),
	);
	const exact = matches.filter((x) => x.row.providerName.toLowerCase() === profile.provider.toLowerCase());
	const choice = binding ? matches.find((x) => x.row.provider === binding) : exact.length === 1 ? exact[0] : undefined;
	const name = profile.id.slice(0, 1).toUpperCase() + profile.id.slice(1);
	const preset = defaults.kind === "ready" ? defaults.defaults : undefined;
	const folder = preset?.location?.kind === "folder" ? preset.location.location.folder : "New scratch folder";
	const start = async () => {
		if (!make || !choice || action.pending || defaults.kind !== "ready") return;
		setBusy(true);
		try {
			await action.run(async (ctx) => {
				const model = { provider: choice.row.provider, model: choice.m.model, thinking: profile.thinking };
				const created = await make.makeWorkspace(
					{
						kind: SessionWorkspace.name,
						name: `Chat with ${name}`,
						input: { model, ...(preset?.shared === false ? { shared: false } : {}), nameFromFirstMessage: true },
					},
					ctx,
				);
				await makeIn(
					created.workspace,
					SelectionKind,
					{ name: agy ? `${name} · Antigravity` : name, input: { profile, antigravity: agy } },
					ctx,
				);
				links.open({ kind: "workspace", workspace: created.workspace }, { kind: "app", app: CodingApp });
			});
		} finally {
			setBusy(false);
		}
	};
	async function load(file: File) {
		try {
			if (file.size > 400000) throw new Error("too large");
			const value: unknown = JSON.parse(await file.text());
			if (checkValue(Profile, value) !== undefined) throw new Error("bad export");
			setProfile(value as Profile);
			setBinding("");
			setAgy(false);
			setIssue(undefined);
		} catch {
			setIssue("Choose a valid Dispatch role JSON from export-agent.mjs.");
		}
	}
	return (
		<div className={styles.stack}>
			<strong>{profile.description}</strong>
			<span>
				{choice?.m.name ?? profile.model} · {profile.thinking} · {choice?.row.name ?? profile.provider}
			</span>
			{models.kind === "ready" && !matches.length ? (
				<ErrorLine text="This model and thinking level are not available here." />
			) : null}
			{matches.length > 0 && (exact.length !== 1 || matches.length > 1) ? (
				<select
					aria-label="Model provider"
					data-named-provider=""
					value={choice?.row.provider ?? ""}
					onChange={(e) => setBinding(e.target.value)}
				>
					<option value="">Choose provider…</option>
					{matches.map((x) => (
						<option key={x.row.provider} value={x.row.provider}>
							{x.row.name} · {x.row.providerName}
						</option>
					))}
				</select>
			) : null}
			<span className={styles.hint}>Fresh session · {folder} · No imported history</span>
			<label>
				<input type="checkbox" checked={agy} disabled={action.pending} onChange={(e) => setAgy(e.target.checked)} />{" "}
				Enable Antigravity (agy acp)
			</label>
			{agy ? (
				<span className={styles.hint}>
					Uses the machine’s agy login and permissions. It can run commands and edit files. Explicit approval
					requests are declined.
				</span>
			) : null}
			<details>
				<summary>Role · {profile.revision.slice(0, 8)}</summary>
				<pre>{profile.instructions}</pre>
			</details>
			<details>
				<summary>Use another Dispatch role</summary>
				<input
					aria-label="Dispatch role JSON"
					type="file"
					accept=".json"
					disabled={action.pending}
					onChange={(e) => {
						const file = e.target.files?.[0];
						if (file) void load(file);
					}}
				/>
				<p>Only import trusted instructions. They will be stored with this session.</p>
			</details>
			<ErrorLine text={issue ?? action.error} />
			<Button
				data-named-start=""
				type="button"
				onClick={start}
				pending={action.pending}
				disabled={!choice || !make || defaults.kind !== "ready" || !!issue || action.pending}
			>
				Start with {name}
			</Button>
		</div>
	);
}
