// The account's Settings part: Slack app credentials (with one-click manifest & redirect URL copy), user OAuth sign-in,
// and signed-in identity. Neither Client Secret nor user tokens ever return to the page after saving.

import { Button, Link } from "@earendil-works/elanor-react";
import {
	ActionRow,
	ErrorLine,
	InputRow,
	LogoutIcon,
	RowList,
	RowNote,
	type ThingSettingsProps,
	useAction,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import type { AccountKind } from "./contract.ts";
import { slackManifest } from "./manifest.ts";
import { messages } from "./messages.ts";

/** What the part reads: its registration's `read` (`web.tsx`). */
export const ACCOUNT_READ = ["connection", "clientId", "hasSecret", "callback", "problem"] as const;

const NEW_APP_URL = "https://api.slack.com/apps?new_app=1";

export function AccountSettings({ held, readOnly }: ThingSettingsProps<typeof AccountKind, typeof ACCOUNT_READ>) {
	const { t } = useMessages(messages);
	const { connection, clientId, hasSecret, callback, problem } = held.data;
	const edit = readOnly ? undefined : held.can.edit;
	const action = useAction(held);
	const [idDraft, setIdDraft] = useState(clientId);
	const [secretDraft, setSecretDraft] = useState("");
	const [copied, setCopied] = useState<"redirect" | "manifest" | null>(null);
	const [authUrl, setAuthUrl] = useState<string>();

	const redirectUrl = `${location.origin}${callback}`;
	const signedIn = connection.kind === "signedIn" ? connection.account : null;

	const copy = (kind: "redirect" | "manifest", text: string) => {
		navigator.clipboard.writeText(text).then(
			() => setCopied(kind),
			() => undefined,
		);
	};

	const saveApp = async () => {
		if (edit === undefined || idDraft.trim() === "" || action.pending) return;
		const secret = secretDraft.trim();
		const args = { clientId: idDraft.trim(), ...(secret === "" ? {} : { secret }) };
		if ((await action.run((ctx) => edit.setApp(args, ctx))).kind === "done") setSecretDraft("");
	};

	const startSignIn = async () => {
		if (edit === undefined || action.pending) return;
		// Open synchronously within the click gesture so popup blockers allow the Slack tab.
		const tab = window.open("about:blank", "_blank");
		if (tab !== null) tab.opener = null;
		const started = await action.run((ctx) => edit.signIn({ origin: location.origin }, ctx));
		if (started.kind !== "done") {
			tab?.close();
			return;
		}
		setAuthUrl(started.value.url);
		if (tab !== null) tab.location.href = started.value.url;
	};

	const expiryLabel = () => {
		if (signedIn === null) return "";
		if (signedIn.expiresAt === null) return t("noExpiry");
		const when = new Date(signedIn.expiresAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
		return signedIn.hasRefresh ? t("autoRefresh", when) : when;
	};

	const statusValue = () => {
		if (signedIn !== null) return `@${signedIn.user}`;
		if (connection.kind === "signingIn") return t("signingIn");
		return t("signedOut");
	};

	return (
		<>
			<RowNote>{t("about")}</RowNote>
			<RowList>
				<ValueRow
					data={{
						"data-slack-account": signedIn?.user ?? "",
						"data-slack-state": connection.kind,
					}}
					label={t(signedIn !== null ? "signedInAs" : "status")}
					value={statusValue()}
				/>
				{signedIn === null ? null : (
					<>
						<ValueRow
							data={{ "data-slack-workspace": signedIn.teamId }}
							label={t("workspace")}
							value={signedIn.team || signedIn.teamId}
						/>
						<ValueRow
							data={{ "data-slack-scopes": String(signedIn.scopeCount) }}
							label={t("scopes")}
							value={t("scopesCount", signedIn.scopeCount)}
						/>
						<ValueRow data={{ "data-slack-expires": "" }} label={t("expires")} value={expiryLabel()} />
					</>
				)}
				{edit === undefined || connection.kind === "needsApp" || connection.kind === "signedIn" ? null : (
					<ValueRow
						control={
							connection.kind === "signingIn" ? (
								<Button
									data-slack-cancel=""
									disabled={action.pending}
									hierarchy="secondary"
									onClick={() => action.run((ctx) => edit.cancelSignIn({}, ctx))}
								>
									{t("cancel")}
								</Button>
							) : (
								<Button
									data-slack-sign-in=""
									disabled={action.pending}
									hierarchy="primary"
									onClick={startSignIn}
								>
									{t("signIn")}
								</Button>
							)
						}
						data={{ "data-slack-auth-action": "" }}
						label={t("signIn")}
					/>
				)}
				{edit === undefined || signedIn === null ? null : (
					<ActionRow
						data={{ "data-slack-sign-out": "" }}
						disabled={action.pending}
						Icon={LogoutIcon}
						label={t("signOut")}
						onChoose={() => action.run((ctx) => edit.signOut({}, ctx))}
					/>
				)}
			</RowList>

			{connection.kind === "signingIn" && authUrl !== undefined ? (
				<RowNote>
					<Link data-slack-open-auth="" href={authUrl} rel="noreferrer" target="_blank">
						{t("openSignIn")}
					</Link>
				</RowNote>
			) : null}

			<ErrorLine text={action.error ?? problem ?? undefined} />

			{edit === undefined ? null : (
				<>
					<RowNote>{t("appNote")}</RowNote>
					<RowList>
						<ValueRow
							control={
								<Button
									data-slack-copy-redirect=""
									hierarchy="secondary"
									onClick={() => copy("redirect", redirectUrl)}
								>
									{t(copied === "redirect" ? "copied" : "copyRedirect")}
								</Button>
							}
							data={{ "data-slack-redirect": redirectUrl }}
							description={redirectUrl}
							label={t("redirectUrl")}
						/>
						<ValueRow
							control={
								<Button
									data-slack-copy-manifest=""
									hierarchy="secondary"
									onClick={() => copy("manifest", slackManifest(redirectUrl))}
								>
									{t(copied === "manifest" ? "copied" : "copyManifest")}
								</Button>
							}
							data={{ "data-slack-manifest": "" }}
							label={t("appTitle")}
						/>
						<InputRow
							data={{ "data-slack-client-id": "" }}
							label={t("clientId")}
							onChange={setIdDraft}
							onSubmit={saveApp}
							placeholder="1234567890.1234567890"
							value={idDraft}
						/>
						<InputRow
							data={{ "data-slack-client-secret": "" }}
							end={
								idDraft.trim() === "" ||
								(secretDraft.trim() === "" && (!hasSecret || idDraft.trim() !== clientId)) ? undefined : (
									<Button
										data-slack-save-app=""
										disabled={action.pending}
										hierarchy="secondary"
										onClick={saveApp}
									>
										{t("saveApp")}
									</Button>
								)
							}
							label={t("clientSecret")}
							onChange={setSecretDraft}
							onSubmit={saveApp}
							placeholder={t(hasSecret ? "secretKept" : "secretNone")}
							secret
							value={secretDraft}
						/>
					</RowList>
					<RowNote>
						<Link data-slack-create-app="" href={NEW_APP_URL} rel="noreferrer" target="_blank">
							{t("createApp")}
						</Link>
					</RowNote>
				</>
			)}

			{signedIn === null ? null : <RowNote>{t("serverHint")}</RowNote>}
		</>
	);
}
