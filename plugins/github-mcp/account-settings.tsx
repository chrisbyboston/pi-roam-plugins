// The account's Settings part: whom agents are signed in to GitHub as, and the token to sign in with. A reader without
// the right to change it sees the account alone.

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
import { messages } from "./messages.ts";

/** What the part reads: its registration's `read` (`web.tsx`). */
export const ACCOUNT_READ = ["account"] as const;

/** GitHub's form for a fine-grained token, its name filled in. */
const NEW_TOKEN = "https://github.com/settings/personal-access-tokens/new?name=Pi+Roam";

export function AccountSettings({ held, readOnly }: ThingSettingsProps<typeof AccountKind, typeof ACCOUNT_READ>) {
	const { t } = useMessages(messages);
	const { account } = held.data;
	const edit = readOnly ? undefined : held.can.edit;
	const action = useAction(held);
	const [draft, setDraft] = useState("");
	const token = draft.trim();
	const signIn = async () => {
		if (edit === undefined || token === "" || action.pending) return;
		// Kept until GitHub took it: a mistyped one is there to correct.
		if ((await action.run((ctx) => edit.signIn({ token }, ctx))).kind === "done") setDraft("");
	};
	return (
		<>
			<RowNote>{t("about")}</RowNote>
			<RowList>
				<ValueRow
					data={{ "data-github-account": account?.login ?? "" }}
					label={t("signedInAs")}
					value={account === null ? t("signedOut") : `@${account.login}`}
				/>
				{account === null ? null : (
					<ValueRow
						data={{ "data-github-expires": "" }}
						label={t("expires")}
						value={
							account.expiresAt === null
								? t("noExpiry")
								: new Date(account.expiresAt).toLocaleDateString(undefined, { dateStyle: "medium" })
						}
					/>
				)}
				{edit === undefined ? null : (
					<InputRow
						data={{ "data-github-token": "" }}
						end={
							token === "" ? undefined : (
								<Button data-github-sign-in="" disabled={action.pending} hierarchy="secondary" onClick={signIn}>
									{t("signIn")}
								</Button>
							)
						}
						label={t(account === null ? "token" : "newToken")}
						onChange={setDraft}
						onSubmit={signIn}
						placeholder="github_pat_…"
						secret
						value={draft}
					/>
				)}
				{edit === undefined || account === null ? null : (
					<ActionRow
						data={{ "data-github-sign-out": "" }}
						disabled={action.pending}
						Icon={LogoutIcon}
						label={t("signOut")}
						onChoose={() => action.run((ctx) => edit.signOut({}, ctx))}
					/>
				)}
			</RowList>
			<ErrorLine text={action.error} />
			{edit === undefined ? null : (
				<RowNote>
					<Link href={NEW_TOKEN} rel="noreferrer" target="_blank">
						{t("createToken")}
					</Link>
				</RowNote>
			)}
			{account === null ? null : <RowNote>{t("serverHint")}</RowNote>}
		</>
	);
}
