// Signing in to X: the X app Pi reads through, then X's own page for it. Shown in the feed's place until there is a
// sign-in, and as the account's settings.

import { Button, Link, Notice } from "@earendil-works/elanor-react";
import { ErrorLine, InputRow, RowList, RowNote, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import type { HeldAccount } from "./account.ts";
import styles from "./bookmarks.module.css";
import type { Problem } from "./contract.ts";
import { messages } from "./messages.ts";
import { XLogo } from "./x-icons.tsx";

const FAILED = {
	signIn: "failedSignIn",
	refused: "failedRefused",
	credits: "failedCredits",
	busy: "failedBusy",
	unreachable: "failedUnreachable",
	other: "failedOther",
} as const;

/** Why X gave nothing, in the reader's words, with X's own after them. */
export function ProblemNotice({
	problem,
	onAgain,
}: {
	readonly problem: Problem;
	readonly onAgain?: (() => void) | undefined;
}) {
	const { t } = useMessages(messages);
	return (
		<Notice.Root className={styles.problem} data-bookmarks-problem={problem.kind} semantic="warning">
			<Notice.Icon />
			<Notice.Title>
				{t(FAILED[problem.kind])}
				{problem.detail === undefined ? "" : ` (${problem.detail})`}
			</Notice.Title>
			{onAgain === undefined ? null : <Notice.Action onClick={onAgain}>{t("tryAgain")}</Notice.Action>}
		</Notice.Root>
	);
}

/** The sign-in, in the feed's place. */
export function Connect({ account }: { readonly account: HeldAccount }) {
	const { t } = useMessages(messages);
	const { connection, problem } = account.data;
	return (
		<div className={styles.connect} data-bookmarks-connect={connection.kind}>
			<XLogo />
			<h2>{t("connectTitle")}</h2>
			<p>{t("connectText")}</p>
			{problem === null ? null : <ProblemNotice problem={problem} />}
			<AccountForm account={account} />
		</div>
	);
}

/** The X app, and signing in and out. */
export function AccountForm({ account }: { readonly account: HeldAccount }) {
	const { t } = useMessages(messages);
	const { connection, clientId } = account.data;
	const { edit } = account.can;
	// Named already, the app is out of the way until someone wants to change it.
	const [open, setOpen] = useState(clientId === "");
	if (edit === undefined)
		return (
			<RowNote>
				{connection.kind === "signedIn" ? `${t("signedInAs")} @${connection.username}` : t("askAdmin")}
			</RowNote>
		);
	return (
		<div className={styles.account}>
			{connection.kind === "needsApp" ? null : <SignIn account={account} edit={edit} />}
			<details onToggle={(event) => setOpen(event.currentTarget.open)} open={open}>
				<summary>{t("appTitle")}</summary>
				<AppForm account={account} edit={edit} onSaved={() => setOpen(false)} />
			</details>
		</div>
	);
}

type Edit = NonNullable<HeldAccount["can"]["edit"]>;

function SignIn({ account, edit }: { readonly account: HeldAccount; readonly edit: Edit }) {
	const { t } = useMessages(messages);
	const action = useAction(account);
	const { connection } = account.data;
	const [address, setAddress] = useState<string>();
	const start = async () => {
		// The tab opens in the press itself: a browser lets no later one open.
		const tab = window.open("about:blank", "_blank");
		if (tab !== null) tab.opener = null;
		const started = await action.run((ctx) => edit.signIn({}, ctx));
		if (started.kind !== "done") return tab?.close();
		setAddress(started.value.url);
		if (tab !== null) tab.location.href = started.value.url;
	};
	if (connection.kind === "signedIn")
		return (
			<div className={styles.signedIn}>
				<span>
					{t("signedInAs")} <b>@{connection.username}</b>
				</span>
				<Button
					disabled={action.pending}
					hierarchy="secondary"
					onClick={() => action.run((ctx) => edit.signOut({}, ctx))}
				>
					{t("signOut")}
				</Button>
			</div>
		);
	return (
		<>
			<Button data-bookmarks-sign-in="" disabled={action.pending} hierarchy="primary" onClick={start}>
				{t("signIn")}
			</Button>
			{connection.kind !== "signingIn" ? null : (
				<p className={styles.quiet}>
					{t("signingIn")}{" "}
					{address === undefined ? null : (
						<Link href={address} rel="noreferrer" target="_blank">
							{t("openSignIn")}
						</Link>
					)}
				</p>
			)}
			<ErrorLine text={action.error} />
		</>
	);
}

function AppForm({
	account,
	edit,
	onSaved,
}: {
	readonly account: HeldAccount;
	readonly edit: Edit;
	readonly onSaved: () => void;
}) {
	const { t } = useMessages(messages);
	const action = useAction(account);
	const { clientId, hasSecret, callback } = account.data;
	const [id, setId] = useState(clientId);
	const [secret, setSecret] = useState("");
	const [copied, setCopied] = useState(false);
	const address = `${location.origin}${callback}`;
	const save = async () => {
		if (id.trim() === "") return;
		const fields = { clientId: id, ...(secret === "" ? {} : { secret }) };
		const saved = await action.run((ctx) => edit.setApp(fields, ctx));
		if (saved.kind !== "done") return;
		setSecret("");
		onSaved();
	};
	const copy = () =>
		navigator.clipboard.writeText(address).then(
			() => setCopied(true),
			() => undefined,
		);
	return (
		<div className={styles.appForm}>
			<p>{t("appText")}</p>
			<div className={styles.callback}>
				<code>{address}</code>
				<Button hierarchy="secondary" onClick={copy}>
					{t(copied ? "copied" : "copy")}
				</Button>
			</div>
			<p>
				<Link href="https://console.x.com" rel="noreferrer" target="_blank">
					{t("appConsole")}
				</Link>
			</p>
			<RowList>
				<InputRow
					data={{ "data-bookmarks-field": "clientId" }}
					label={t("clientId")}
					onChange={setId}
					onSubmit={save}
					value={id}
				/>
				<InputRow
					data={{ "data-bookmarks-field": "secret" }}
					label={t("secret")}
					onChange={setSecret}
					onSubmit={save}
					placeholder={t(hasSecret ? "secretKept" : "secretNone")}
					secret
					value={secret}
				/>
			</RowList>
			<Button
				data-bookmarks-save-app=""
				disabled={id.trim() === "" || action.pending}
				hierarchy="secondary"
				onClick={save}
			>
				{t("save")}
			</Button>
			<ErrorLine text={action.error} />
			<p className={styles.quiet}>{t("appCost")}</p>
		</div>
	);
}
