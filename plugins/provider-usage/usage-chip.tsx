// A chat's own usage, in the footer of its composer: with several chats side by side each shows the provider and the
// lowest remaining limit of the model it is on, whichever of them the page addresses.
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { ProviderMark } from "@earendil-works/pi-roam/v1/web/providers";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { USAGE_MODAL_ROUTE } from "./contract.ts";
import { formatPercent, summarizeForChip } from "./format.ts";
import { messages } from "./messages.ts";
import styles from "./usage.module.css";
import { useUsage } from "./usage-context.ts";
import { type UsageChat, usageRoute } from "./usage-route.ts";

/** Nothing outside a chat: a new chat's composer has no conversation, and its model is not picked for good yet. */
export function ComposerUsage({ where: { session, conversation } }: ComposerButtonProps) {
	return session === undefined || conversation === undefined ? null : (
		<UsageChip conversation={conversation} session={session} />
	);
}

function UsageChip(chat: UsageChat) {
	const { model, active } = useUsage(chat.session, chat);
	const { t } = useMessages(messages);
	if (!model || !active) return null;

	const summary = summarizeForChip([active], model);
	const severity = summary.anyNeedsSignIn ? "warn" : summary.severity;
	const remaining = summary.tightestRemaining === null ? null : formatPercent(summary.tightestRemaining);
	const detail =
		summary.tightestLabel !== null && remaining !== null
			? `${summary.tightestLabel}: ${t("remaining", remaining)}`
			: t("chipUnavailable", active.name);

	return (
		<button
			aria-label={`${t("chipLabel")}: ${detail}`}
			className={styles.chip}
			data-provider-usage-chip=""
			data-severity={severity}
			onClick={() => openModalRoute(USAGE_MODAL_ROUTE, usageRoute.format(chat))}
			title={detail}
			type="button"
		>
			<span aria-hidden="true" className={styles.chipIcon}>
				<ProviderMark kind={active.kind} name={active.name} size="14px" />
			</span>
			{remaining === null ? null : <span data-provider-usage-chip-pct="">{remaining}</span>}
		</button>
	);
}
