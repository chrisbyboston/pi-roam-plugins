// The active chat's usage, or a provider overview outside a session.
import { MonitoringIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem } from "@earendil-works/pi-roam/v1/web/chrome";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { ProviderMark } from "@earendil-works/pi-roam/v1/web/providers";
import { USAGE_MODAL_ROUTE, USAGE_TITLE_BAR_ITEM } from "./contract.ts";
import { formatPercent, summarizeForChip } from "./format.ts";
import { messages } from "./messages.ts";
import styles from "./usage.module.css";
import { useUsageContext } from "./usage-context.ts";

export function UsageChip() {
	const { person, snapshot, scope, active } = useUsageContext();
	const { t } = useMessages(messages);
	if (!person) return null;

	const summary = summarizeForChip(snapshot?.providers ?? [], scope);
	const severity = summary.anyNeedsSignIn ? "warn" : summary.severity;
	const pctText = summary.tightestRemaining === null ? null : formatPercent(summary.tightestRemaining);
	const detail =
		summary.tightestLabel && pctText
			? `${summary.tightestLabel}: ${t("remaining", pctText)}`
			: active
				? t("chipUnavailable", active.name)
				: null;

	return (
		<TitleBarItem id={USAGE_TITLE_BAR_ITEM}>
			<button
				aria-label={detail ? `${t("chipLabel")}: ${detail}` : t("chipLabel")}
				className={styles.chip}
				data-provider-usage-chip=""
				data-severity={severity}
				onClick={() => openModalRoute(USAGE_MODAL_ROUTE)}
				title={detail ?? t("chipLabel")}
				type="button"
			>
				<span aria-hidden="true" className={styles.chipIcon}>
					{active ? <ProviderMark kind={active.kind} name={active.name} size="16px" /> : <MonitoringIcon />}
				</span>
				{pctText !== null ? (
					<>
						<span aria-hidden="true" className={styles.dot} data-severity={severity} />
						<span data-provider-usage-chip-pct="">{pctText}</span>
					</>
				) : null}
			</button>
		</TitleBarItem>
	);
}
