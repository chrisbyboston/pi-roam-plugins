// Settings face and Make form for `WorkflowsKind`: Admin-only configuration of the repository, merge policy,
// and agent roles (each with name, instructions, model + thinking level, and optional tools allowlist).

import { Button } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
	ErrorLine,
	InputRow,
	type MakeProps,
	PickRow,
	RowList,
	RowNote,
	type ThingSettingsProps,
	useAction,
	useMakeState,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { useState } from "react";
import type { MergePolicy, RepositorySettings, WorkflowRole, WorkflowsChange, WorkflowsKind } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./workflows.module.css";

/** What the Settings part reads (`thingPage`'s `settings.read`). */
export const WORKFLOWS_READ = ["repository", "target", "policy", "roles", "profiles"] as const;

type RepoDraft = { profile: string; base: string; requiredChecks: string };

type RoleDraft = {
	key: string;
	name: string;
	instructions: string;
	model: ModelChoice | null;
	tools: string;
};

const repoToDraft = (repo: RepositorySettings | null): RepoDraft => ({
	profile: repo?.profile ?? "",
	base: repo?.base ?? "main",
	requiredChecks: repo?.requiredChecks.join("\n") ?? "./scripts/check",
});

const parseRepoDraft = (draft: RepoDraft): RepositorySettings => ({
	profile: draft.profile,
	base: draft.base.trim() || "main",
	requiredChecks: draft.requiredChecks
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0),
});

function parsePolicyDraft(raw: string): { readonly value: MergePolicy | null } | { readonly error: string } {
	const trimmed = raw.trim();
	if (trimmed.length === 0) return { value: null };
	try {
		const parsed = JSON.parse(trimmed) as MergePolicy;
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
			return { error: "Policy must be a JSON object or blank." };
		}
		return { value: parsed };
	} catch (error) {
		return { error: `Invalid policy JSON: ${error instanceof Error ? error.message : String(error)}` };
	}
}

function roleToDraft(role: WorkflowRole, index: number): RoleDraft {
	return {
		key: `role-${index}-${role.name}`,
		name: role.name,
		instructions: role.instructions,
		model: role.model,
		tools: role.tools === null ? "" : role.tools.join(", "),
	};
}

function parseRoleDrafts(
	drafts: readonly RoleDraft[],
): { readonly value: WorkflowRole[] } | { readonly error: string } {
	const roles: WorkflowRole[] = [];
	for (const draft of drafts) {
		const name = draft.name.trim();
		if (!name) return { error: "Every role must have a name." };
		if (draft.model === null) return { error: `Role "${name}" must have a model selected.` };
		const toolsRaw = draft.tools
			.split(",")
			.map((item) => item.trim())
			.filter((item) => item.length > 0);
		roles.push({
			name,
			instructions: draft.instructions,
			model: draft.model,
			tools: toolsRaw.length === 0 ? null : toolsRaw,
		});
	}
	return { value: roles };
}

export function WorkflowsMake({ onState }: MakeProps<WorkflowsChange>) {
	const { t } = useMessages(messages);
	useMakeState(onState, () => ({ kind: "ready", input: {} }), []);
	return (
		<div data-workflows-make="">
			<RowNote>{t("policyNote")}</RowNote>
			<RowNote>{t("rolesNote")}</RowNote>
		</div>
	);
}

export function WorkflowsSettings({
	held,
	readOnly,
	workspace,
}: ThingSettingsProps<typeof WorkflowsKind, typeof WORKFLOWS_READ>) {
	const { t } = useMessages(messages);
	const { repository, target, policy, roles } = held.data;
	const edit = readOnly ? undefined : held.can.edit;
	const action = useAction(held);
	const offeredModels = useSessionModels(workspace, "new");
	const models = offeredModels.kind === "ready" ? offeredModels.rows : undefined;

	const [repoDraft, setRepoDraft] = useState<RepoDraft>(() => repoToDraft(repository));
	const [roleDrafts, setRoleDrafts] = useState<RoleDraft[]>(() => roles.map(roleToDraft));
	const [nextRoleKey, setNextRoleKey] = useState(() => roles.length + 1);
	const [formError, setFormError] = useState<string | undefined>();

	if (edit === undefined) {
		return (
			<div className={styles.settingsStack} data-workflows-settings="">
				<RowList>
					<ValueRow
						label={t("repositoryName")}
						value={repository === null ? t("notConfigured") : (target ?? t("profileMissing", repository.profile))}
					/>
					<ValueRow
						label={t("policyHeading")}
						value={policy === null || target === null ? t("noPolicy") : t("policyFor", target)}
					/>
					<ValueRow
						label={t("rolesHeading")}
						value={roles.length === 0 ? t("noRoles") : roles.map((r) => r.name).join(", ")}
					/>
				</RowList>
				<RowNote>{t("policyNote")}</RowNote>
			</div>
		);
	}

	const save = async (call: (ctx: Context) => Promise<unknown>) => {
		setFormError(undefined);
		await action.run(call);
	};

	const saveRepository = () => {
		void save((ctx) => edit.configure({ repository: parseRepoDraft(repoDraft) }, ctx));
	};

	const saveRoles = () => {
		const parsed = parseRoleDrafts(roleDrafts);
		if ("error" in parsed) {
			setFormError(parsed.error);
			return;
		}
		void save((ctx) => edit.configure({ roles: parsed.value }, ctx));
	};

	return (
		<div className={styles.settingsStack} data-workflows-settings="">
			<section className={styles.section}>
				<h3 className={styles.sectionHeading}>{t("repositoryHeading")}</h3>
				<RowList>
					<PickRow
						data={{ "data-workflows-profile": repoDraft.profile }}
						label={t("repositoryName")}
						onPick={(profile) => setRepoDraft((prev) => ({ ...prev, profile }))}
						options={(held.data.profiles ?? []).map(({ name, repository: of }) => ({
							value: name,
							label: `${name} (${of})`,
						}))}
						placeholder={repoDraft.profile ? t("profileMissing", repoDraft.profile) : t("pickProfile")}
						presentation="dropdown"
						value={repoDraft.profile}
					/>
					<InputRow
						label={t("baseBranch")}
						onChange={(value) => setRepoDraft((prev) => ({ ...prev, base: value }))}
						value={repoDraft.base}
					/>
				</RowList>
				<RowNote>{t("profileNote")}</RowNote>
				{policy === null ? null : <RowNote>{t("policyGoes")}</RowNote>}
				<label className={styles.fieldGroup}>
					<span className={styles.fieldLabel}>{t("requiredChecks")}</span>
					<textarea
						className={styles.codeTextarea}
						onChange={(event) => setRepoDraft((prev) => ({ ...prev, requiredChecks: event.target.value }))}
						value={repoDraft.requiredChecks}
					/>
				</label>
				<div className={styles.actionsRow}>
					<Button
						data-workflows-save-repo=""
						disabled={action.pending}
						hierarchy="secondary"
						onClick={saveRepository}
					>
						{t("save")}
					</Button>
					{repository === null ? null : (
						<Button
							disabled={action.pending}
							hierarchy="secondary"
							onClick={() => {
								void save((ctx) => edit.configure({ repository: null }, ctx));
							}}
						>
							{t("clearRepository")}
						</Button>
					)}
				</div>
			</section>

			{/* Another target starts with no policy, and with an empty field: the old one's text must not look like its rule. */}
			<PolicySection
				key={target ?? ""}
				onSave={(value) => void save((ctx) => edit.configure({ policy: value }, ctx))}
				pending={action.pending}
				policy={policy}
				target={target}
			/>

			<section className={styles.section}>
				<h3 className={styles.sectionHeading}>{t("rolesHeading")}</h3>
				<RowNote>{t("rolesNote")}</RowNote>
				{roleDrafts.map((role, index) => (
					<div className={styles.roleCard} data-workflows-role={role.name || role.key} key={role.key}>
						<RowList>
							<InputRow
								label={t("roleName")}
								onChange={(value) =>
									setRoleDrafts((prev) =>
										prev.map((item, i) => (i === index ? { ...item, name: value } : item)),
									)
								}
								value={role.name}
							/>
							<ModelPicker
								models={models}
								onChange={(nextModel) =>
									setRoleDrafts((prev) =>
										prev.map((item, i) => (i === index ? { ...item, model: nextModel } : item)),
									)
								}
								value={role.model}
								variant="rows"
							/>
							<InputRow
								label={t("roleTools")}
								onChange={(value) =>
									setRoleDrafts((prev) =>
										prev.map((item, i) => (i === index ? { ...item, tools: value } : item)),
									)
								}
								value={role.tools}
							/>
						</RowList>
						<label className={styles.fieldGroup}>
							<span className={styles.fieldLabel}>{t("roleInstructions")}</span>
							<textarea
								className={styles.textarea}
								onChange={(event) =>
									setRoleDrafts((prev) =>
										prev.map((item, i) =>
											i === index ? { ...item, instructions: event.target.value } : item,
										),
									)
								}
								value={role.instructions}
							/>
						</label>
						<div className={styles.actionsRow}>
							<Button
								disabled={action.pending}
								hierarchy="secondary"
								onClick={() => setRoleDrafts((prev) => prev.filter((_, i) => i !== index))}
							>
								{t("removeRole")}
							</Button>
						</div>
					</div>
				))}
				<div className={styles.actionsRow}>
					<Button
						data-workflows-add-role=""
						disabled={action.pending}
						hierarchy="secondary"
						onClick={() => {
							const key = `role-new-${nextRoleKey}`;
							setNextRoleKey((n) => n + 1);
							setRoleDrafts((prev) => [...prev, { key, name: "", instructions: "", model: null, tools: "" }]);
						}}
					>
						{t("addRole")}
					</Button>
					<Button data-workflows-save-roles="" disabled={action.pending} hierarchy="secondary" onClick={saveRoles}>
						{t("save")}
					</Button>
				</div>
			</section>

			<ErrorLine text={formError ?? action.error} />
		</div>
	);
}

function PolicySection({
	policy,
	target,
	pending,
	onSave,
}: {
	readonly policy: MergePolicy | null;
	readonly target: string | null;
	readonly pending: boolean;
	readonly onSave: (policy: MergePolicy | null) => void;
}) {
	const { t } = useMessages(messages);
	const [draft, setDraft] = useState(() => (policy === null ? "" : JSON.stringify(policy, null, 2)));
	const [error, setError] = useState<string>();
	return (
		<section className={styles.section}>
			<h3 className={styles.sectionHeading}>{t("policyHeading")}</h3>
			<RowNote>{t("policyNote")}</RowNote>
			<RowList>
				<ValueRow
					data={{ "data-workflows-target": "" }}
					label={t("policyTarget")}
					value={target ?? t("notConfigured")}
				/>
			</RowList>
			<label className={styles.fieldGroup}>
				<span className={styles.fieldLabel}>{t("policyJson")}</span>
				<textarea
					className={styles.codeTextarea}
					data-workflows-policy-input=""
					onChange={(event) => setDraft(event.target.value)}
					value={draft}
				/>
			</label>
			<ErrorLine text={error} />
			<div className={styles.actionsRow}>
				<Button
					data-workflows-save-policy=""
					disabled={pending}
					hierarchy="secondary"
					onClick={() => {
						const parsed = parsePolicyDraft(draft);
						setError("error" in parsed ? parsed.error : undefined);
						if ("value" in parsed) onSave(parsed.value);
					}}
				>
					{t("save")}
				</Button>
			</div>
		</section>
	);
}
