// The X account as the page holds it.

import { PI_WORKSPACE } from "@earendil-works/pi-roam/v1";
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

/** Pi's one X account; `unavailable` for a reader who may not see the bookmarks. */
export function useAccount(): AccountHold {
	const accounts = useThings(PI_WORKSPACE, { kind: AccountKind });
	const row = accounts.kind === "ready" ? accounts.rows[0] : undefined;
	const hold = useThing(AccountKind, PI_WORKSPACE, row?.thing as Parameters<typeof useThing<typeof AccountKind>>[2], READ);
	if (accounts.kind === "failed") return accounts;
	return accounts.kind !== "loading" && row === undefined ? { kind: "unavailable", why: undefined } : hold;
}
