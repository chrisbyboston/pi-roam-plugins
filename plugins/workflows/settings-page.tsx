// Settings face and Make form for `WorkflowsKind`: Admin-only configuration of the repository, merge policy,
// and agent roles (each with name, instructions, model + thinking level, and optional tools allowlist).

import { Button } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
	ErrorLine,
	InputRow,
	type MakeProps,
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
export const WORKFLOWS_READ = ["repository", "policy", "roles"] as const;

type RepoDraft = {
	repository: string;
	checkout: string;
	remote: string;
	base: string;
	worktrees: string;
	requiredChecks: string;
	ciConfigPath: string;
	ciCommand: string;
	trustedKeys: string;
};

type RoleDraft = {
	key: string;
	name: string;
	instructions: string;
	model: ModelChoice | null;
	tools: string;
};

function repoToDraft(repo: RepositorySettings | null): RepoDraft {
	if (repo === null) {
		return {
			repository: "",
			checkout: "",
			remote: "origin",
			base: "main",
			worktrees: "",
			requiredChecks: "./scripts/check",
			ciConfigPath: "",
			ciCommand: "",
			trustedKeys: "{}",
		};
	}
	return {
		repository: repo.repository,
		checkout: repo.checkout,
		remote: repo.remote,
		base: repo.base,
		worktrees: repo.worktrees,
		requiredChecks: repo.requiredChecks.join("\n"),
		ciConfigPath: repo.ciConfigPath,
		ciCommand: repo.ciCommand?.join(" ") ?? "",
		trustedKeys: JSON.stringify(repo.trustedKeys, null, 2),
	};
}

function parseRepoDraft(draft: RepoDraft): { readonly value: RepositorySettings } | { readonly error: string } {
	let trustedKeys: Record<string, string[]>;
	try {
		const parsed = JSON.parse(draft.trustedKeys.trim() || "{}") as unknown;
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
			return { error: "Trusted keys must be a JSON object mapping worker names to PEM arrays." };
		}
		trustedKeys = parsed as Record<string, string[]>;
	} catch (error) {
		return { error: `Invalid trusted keys JSON: ${error instanceof Error ? error.message : String(error)}` };
	}
	const requiredChecks = draft.requiredChecks
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
	const ciCommandParts = draft.ciCommand
		.trim()
		.split(/\s+/)
		.filter((part) => part.length > 0);
	return {
		value: {
			repository: draft.repository.trim(),
			checkout: draft.checkout.trim(),
			remote: draft.remote.trim() || "origin",
			base: draft.base.trim() || "main",
			worktrees: draft.worktrees.trim(),
			requiredChecks,
			ciConfigPath: draft.ciConfigPath.trim(),
			...(ciCommandParts.length > 0 ? { ciCommand: ciCommandParts } : {}),
			trustedKeys,
		},
	};
}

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
	const { repository, policy, roles } = held.data;
	const edit = readOnly ? undefined : held.can.edit;
	const action = useAction(held);
	const offeredModels = useSessionModels(workspace, "new");
	const models = offeredModels.kind === "ready" ? offeredModels.rows : undefined;

	const [repoDraft, setRepoDraft] = useState<RepoDraft>(() => repoToDraft(repository));
	const [policyDraft, setPolicyDraft] = useState<string>(() =>
		policy === null ? "" : JSON.stringify(policy, null, 2),
	);
	const [roleDrafts, setRoleDrafts] = useState<RoleDraft[]>(() => roles.map(roleToDraft));
	const [nextRoleKey, setNextRoleKey] = useState(() => roles.length + 1);
	const [formError, setFormError] = useState<string | undefined>();

	if (edit === undefined) {
		return (
			<div className={styles.settingsStack} data-workflows-settings="">
				<RowList>
					<ValueRow
						label={t("repositoryName")}
						value={repository === null ? t("notConfigured") : `${repository.repository} (${repository.base})`}
					/>
					{repository === null ? null : (
						<>
							<ValueRow label={t("checkoutFolder")} value={repository.checkout} />
							<ValueRow label={t("worktreesFolder")} value={repository.worktrees} />
							<ValueRow label={t("ciConfigPath")} value={repository.ciConfigPath} />
						</>
					)}
					<ValueRow label={t("policyHeading")} value={policy === null ? t("noPolicy") : policy.target} />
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
		const parsed = parseRepoDraft(repoDraft);
		if ("error" in parsed) {
			setFormError(parsed.error);
			return;
		}
		void save((ctx) => edit.configure({ repository: parsed.value }, ctx));
	};

	const savePolicy = () => {
		const parsed = parsePolicyDraft(policyDraft);
		if ("error" in parsed) {
			setFormError(parsed.error);
			return;
		}
		void save((ctx) => edit.configure({ policy: parsed.value }, ctx));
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
					<InputRow
						label={t("repositoryName")}
						onChange={(value) => setRepoDraft((prev) => ({ ...prev, repository: value }))}
						value={repoDraft.repository}
					/>
					<InputRow
						label={t("checkoutFolder")}
						onChange={(value) => setRepoDraft((prev) => ({ ...prev, checkout: value }))}
						value={repoDraft.checkout}
					/>
					<InputRow
						label={t("remoteName")}
						onChange={(value) => setRepoDraft((prev) => ({ ...prev, remote: value }))}
						value={repoDraft.remote}
					/>
					<InputRow
						label={t("baseBranch")}
						onChange={(value) => setRepoDraft((prev) => ({ ...prev, base: value }))}
						value={repoDraft.base}
					/>
					<InputRow
						label={t("worktreesFolder")}
						onChange={(value) => setRepoDraft((prev) => ({ ...prev, worktrees: value }))}
						value={repoDraft.worktrees}
					/>
					<InputRow
						label={t("ciConfigPath")}
						onChange={(value) => setRepoDraft((prev) => ({ ...prev, ciConfigPath: value }))}
						value={repoDraft.ciConfigPath}
					/>
					<InputRow
						label={t("ciCommand")}
						onChange={(value) => setRepoDraft((prev) => ({ ...prev, ciCommand: value }))}
						value={repoDraft.ciCommand}
					/>
				</RowList>
				<label className={styles.fieldGroup}>
					<span className={styles.fieldLabel}>{t("requiredChecks")}</span>
					<textarea
						className={styles.codeTextarea}
						onChange={(event) => setRepoDraft((prev) => ({ ...prev, requiredChecks: event.target.value }))}
						value={repoDraft.requiredChecks}
					/>
				</label>
				<label className={styles.fieldGroup}>
					<span className={styles.fieldLabel}>{t("trustedKeys")}</span>
					<textarea
						className={styles.codeTextarea}
						onChange={(event) => setRepoDraft((prev) => ({ ...prev, trustedKeys: event.target.value }))}
						value={repoDraft.trustedKeys}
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

			<section className={styles.section}>
				<h3 className={styles.sectionHeading}>{t("policyHeading")}</h3>
				<RowNote>{t("policyNote")}</RowNote>
				<label className={styles.fieldGroup}>
					<span className={styles.fieldLabel}>{t("policyJson")}</span>
					<textarea
						className={styles.codeTextarea}
						data-workflows-policy-input=""
						onChange={(event) => setPolicyDraft(event.target.value)}
						value={policyDraft}
					/>
				</label>
				<div className={styles.actionsRow}>
					<Button
						data-workflows-save-policy=""
						disabled={action.pending}
						hierarchy="secondary"
						onClick={savePolicy}
					>
						{t("save")}
					</Button>
				</div>
			</section>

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
