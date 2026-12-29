import { Button } from "@earendil-works/elanor-react";
import { checkValue } from "@earendil-works/pi-roam/v1";
import { ErrorLine, useAction } from "@earendil-works/pi-roam/v1/web";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { useState } from "react";
import { title } from "./choices.ts";
import { Library, Profile, rolesFor, type Selection } from "./contract.ts";
import { type Delegate, delegates } from "./delegates.ts";
import { opie } from "./opie.generated.ts";
import styles from "./picker.module.css";

export function AgentSettings() {
	const [library, save] = usePreference(Library);
	const { pending, error, run } = useAction();
	const [preview, setPreview] = useState<Profile>();
	const [issue, setIssue] = useState<string>();
	const roles = rolesFor(library, opie);
	const update = (item: Selection, key: Delegate["key"], on: boolean) =>
		void run((ctx) =>
			save(
				item.profile.id === opie.id
					? { ...library, [key === "antigravity" ? "opieAgy" : "opieMuse"]: on }
					: {
							...library,
							roles: library.roles.map((r) => (r.profile.id === item.profile.id ? { ...r, [key]: on } : r)),
						},
				ctx,
			),
		);
	const remove = (id: string) =>
		void run((ctx) => save({ ...library, roles: library.roles.filter((r) => r.profile.id !== id) }, ctx));
	async function load(file: File) {
		setPreview(undefined);
		setIssue(undefined);
		try {
			if (file.size > 400000) throw new Error();
			const value: unknown = JSON.parse(await file.text());
			if (checkValue(Profile, value) !== undefined) throw new Error();
			const p = value as Profile;
			if (roles.some((r) => r.profile.id === p.id))
				return setIssue("That agent already exists. Remove it before importing a replacement.");
			setPreview(p);
		} catch {
			setIssue("Choose a Dispatch role JSON from export-agent.mjs.");
		}
	}
	return (
		<div className={styles.stack} data-agent-settings="">
			<div>Pick an agent in the new chat model menu. Changes here apply to future chats only.</div>
			<div className={styles.hint}>
				Workers use their own CLI login and permissions on the working machine. They can edit files and run
				commands. Explicit approvals are declined. Muse Code requires a subscription (muse login).
			</div>
			{roles.map((r) => (
				<section className={styles.role} data-agent-settings-id={r.profile.id} key={r.profile.id}>
					<strong>{title(r.profile.id)}</strong>
					<span className={styles.hint}>
						{r.profile.model} · {r.profile.thinking}
					</span>
					<details>
						<summary>Instructions</summary>
						<pre>{r.profile.instructions}</pre>
					</details>
					<div className={styles.actions}>
						{delegates.map(({ key, label }) => (
							<label key={key}>
								<input
									type="checkbox"
									data-worker={key}
									disabled={pending}
									checked={r[key] ?? false}
									onChange={(e) => update(r, key, e.target.checked)}
								/>{" "}
								{label}
							</label>
						))}
						{r.profile.id !== opie.id ? (
							<Button
								density="compact"
								hierarchy="tertiary"
								disabled={pending}
								onClick={() => remove(r.profile.id)}
							>
								Remove
							</Button>
						) : null}
					</div>
				</section>
			))}
			<strong>Import a Dispatch role</strong>
			<div className={styles.hint}>
				Only import trusted instructions. Roles are saved in your preferences and copied into chats where you use
				them, including shared chats.
			</div>
			<input
				type="file"
				aria-label="Dispatch role JSON"
				accept=".json"
				disabled={pending}
				onChange={(e) => {
					const file = e.target.files?.[0];
					if (file) void load(file);
					e.target.value = "";
				}}
			/>
			{preview ? (
				<>
					<strong>{preview.description}</strong>
					<pre>{preview.instructions}</pre>
					<Button
						disabled={pending}
						onClick={() =>
							void run((ctx) =>
								save({ ...library, roles: [...library.roles, { profile: preview, antigravity: false }] }, ctx),
							).then((r) => {
								if (r.kind === "done") setPreview(undefined);
							})
						}
					>
						Add {title(preview.id)}
					</Button>
				</>
			) : null}
			<ErrorLine text={issue ?? error} />
		</div>
	);
}
