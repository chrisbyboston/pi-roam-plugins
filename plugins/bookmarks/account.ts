// The X account as the page holds it.

import { idOf, PI_WORKSPACE } from "@earendil-works/pi-roam/v1";
import { type Hold, useThing, useThings } from "@earendil-works/pi-roam/v1/web";
import { AccountKind } from "./contract.ts";

const READ = [
	"connection",
	"clientId",
	"hasSecret",
	"callback",
	"posts",
	"chats",
	"older",
	"reading",
	"problem",
] as const;

export type AccountHold = Hold<typeof AccountKind.contract, typeof READ>;
export type HeldAccount = Extract<AccountHold, { kind: "ready" }>["held"];

/** Pi's one X account. Home asks only for the read permission, never for feed data. */
function useAccountThing() {
	const accounts = useThings(PI_WORKSPACE, { kind: AccountKind });
	const row = accounts.kind === "ready" ? accounts.rows[0] : undefined;
	return { accounts, thing: row && idOf(AccountKind, row) };
}

export function useCanReadBookmarks(): boolean {
	const { thing } = useAccountThing();
	const hold = useThing(AccountKind, PI_WORKSPACE, thing, []);
	return hold.kind === "ready" && hold.held.can.read !== undefined;
}

/** `unavailable` for a reader who may not see the bookmarks. */
export function useAccount(): AccountHold {
	const { accounts, thing } = useAccountThing();
	const hold = useThing(AccountKind, PI_WORKSPACE, thing, READ);
	if (accounts.kind === "failed") return accounts;
	return accounts.kind !== "loading" && thing === undefined ? { kind: "unavailable", why: undefined } : hold;
}
