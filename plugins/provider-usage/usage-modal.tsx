// Provider Usage modal route (`?modal=chrisbyboston.provider-usage.usage`).
// Renders in Pi Roam's native `SheetFrame` (modal on desktop, full-screen drawer on phones).

import { Button } from "@earendil-works/elanor-react";
import {
	ErrorIcon,
	RefreshIcon,
	RowHeading,
	RowNote,
	SheetFrame,
	useAction,
	useMessages,
	WarningIcon,
} from "@earendil-works/pi-roam/v1/web";
import type { ModalRouteProps } from "@earendil-works/pi-roam/v1/web/kit";
import { ProviderMark } from "@earendil-works/pi-roam/v1/web/providers";
import { useEffect, useState } from "react";
import type { ProviderQuota, QuotaWindow } from "./contract.ts";
import {
	formatAge,
	formatCountdown,
	formatExtraUsage,
	formatPercent,
	formatResetTime,
	windowSeverity,
} from "./format.ts";
import { messages } from "./messages.ts";
import styles from "./usage.module.css";
import { usePagePlace, useUsage } from "./usage-context.ts";
import type { UsageChat } from "./usage-route.ts";

/** Every provider's usage, the chat's own first: the chat whose chip was pressed, else the one the page addresses. */
export function UsageModalRoute({ close, route }: ModalRouteProps<UsageChat | undefined>) {
	const page = usePagePlace();
	const { held, snapshot, active } = useUsage(route.value?.session ?? page.workspace, route.value ?? page.chat);
	const { t } = useMessages(messages);
	const refreshAction = useAction();

	// Tick once every 30s while the modal is open so relative countdowns & ages stay accurate.
	const [nowMs, setNowMs] = useState(() => Date.now());
	useEffect(() => {
		const timer = setInterval(() => setNowMs(Date.now()), 30_000);
		return () => clearInterval(timer);
	}, []);

	const busy = refreshAction.pending || snapshot?.refreshing === true;

	const onRefresh = () => {
		if (held.kind !== "ready") return;
		const { plain } = held.held;
		void refreshAction.run((ctx) => plain.refresh({ force: true }, ctx));
	};

	const supported = (snapshot?.providers ?? []).filter((p) => p.status !== "unsupported");
	if (active) supported.sort((a, b) => Number(b === active) - Number(a === active));
	const unsupported = snapshot ? snapshot.providers.filter((p) => p.status === "unsupported") : [];

	return (
		<SheetFrame onClose={close} title={t("title")}>
			<div className={styles.modalBody} data-provider-usage-modal="">
				<div className={styles.toolbar}>
					<span className={styles.metaText} data-provider-usage-updated="">
						{snapshot?.updatedAt != null ? t("updatedAt", formatAge(snapshot.updatedAt, nowMs)) : t("loading")}
					</span>
					<Button
						data-provider-usage-refresh=""
						disabled={held.kind !== "ready" || busy}
						hierarchy="secondary"
						onClick={onRefresh}
					>
						<RefreshIcon />
						{busy ? t("refreshing") : t("refresh")}
					</Button>
				</div>

				{held.kind === "loading" ? <RowNote>{t("loading")}</RowNote> : null}
				{held.kind === "ready" && snapshot && snapshot.providers.length === 0 ? (
					<RowNote data-provider-usage-empty="">{t("empty")}</RowNote>
				) : null}

				{supported.map((provider) => (
					<ProviderCard current={provider === active} key={provider.provider} nowMs={nowMs} provider={provider} />
				))}

				{unsupported.length > 0 ? (
					<section data-provider-usage-unsupported="">
						<RowHeading>{t("unsupportedHeading")}</RowHeading>
						<div className={styles.unsupportedList}>
							{unsupported.map((provider) => (
								<div
									className={styles.unsupportedRow}
									data-provider-usage-row={provider.providerType}
									key={provider.provider}
								>
									<ProviderMark kind={provider.kind} name={provider.name} size="16px" />
									<div>
										<span className={styles.unsupportedName}>{provider.name}</span>
										{provider === active ? ` · ${t("currentChat")}` : null}
										{provider.reason ? ` — ${provider.reason}` : null}
									</div>
								</div>
							))}
						</div>
					</section>
				) : null}
			</div>
		</SheetFrame>
	);
}

function ProviderCard({
	provider,
	nowMs,
	current,
}: {
	readonly provider: ProviderQuota;
	readonly nowMs: number;
	readonly current: boolean;
}) {
	const { t } = useMessages(messages);
	const prepaid = provider.providerType === "google" || provider.providerType === "compatible";
	const linked = provider.linkedUsage;
	const showStaleOrError = provider.error !== null;
	const isHardError = provider.status === "error" || provider.status === "needs_sign_in";

	return (
		<article
			className={styles.card}
			data-provider-usage-card={provider.providerType}
			data-provider-usage-status={provider.status}
		>
			<header className={styles.cardHeader}>
				<div className={styles.providerTitle}>
					<ProviderMark kind={provider.kind} name={provider.name} size="20px" />
					<div className={styles.providerNames}>
						<span className={styles.providerName}>
							{provider.name}
							{current ? ` · ${t("currentChat")}` : null}
						</span>
						{provider.accountLabel ? <span className={styles.accountLabel}>{provider.accountLabel}</span> : null}
					</div>
				</div>
				{provider.plan ? <span className={styles.planBadge}>{provider.plan}</span> : null}
			</header>

			{showStaleOrError ? (
				<div
					className={styles.noticeBanner}
					data-kind={isHardError ? "error" : "warn"}
					data-provider-usage-error={provider.error?.code}
				>
					{isHardError ? <ErrorIcon /> : <WarningIcon />}
					<span>
						{provider.status === "stale" ? `${t("staleBanner")}: ` : null}
						{provider.error?.message}
						{provider.retryAt != null && provider.retryAt > nowMs
							? ` (${t("retryIn", formatCountdown(provider.retryAt, nowMs))})`
							: null}
					</span>
				</div>
			) : null}

			{provider.windows.length > 0 ? (
				<div className={styles.windows}>
					{provider.windows.map((win) => (
						<WindowBar key={win.id} nowMs={nowMs} win={win} />
					))}
				</div>
			) : provider.status === "ok" && !prepaid ? (
				<span className={styles.metaText}>{provider.reason ?? t("unknownWindow")}</span>
			) : null}

			{provider.extraUsage !== null &&
			(provider.extraUsage.enabled !== false ||
				provider.extraUsage.unlimited === true ||
				provider.extraUsage.used !== null ||
				provider.extraUsage.remaining !== null ||
				provider.extraUsage.note !== null) ? (
				<div className={styles.subSection} data-provider-usage-extra="">
					<span className={styles.subHeading}>{prepaid ? t("prepaidHeading") : t("extraUsageHeading")}</span>
					<span className={styles.subValue}>{formatExtraUsage(provider.extraUsage)}</span>
				</div>
			) : null}

			{provider.resets !== null && (provider.resets.availableCount > 0 || provider.resets.grants.length > 0) ? (
				<div className={styles.subSection} data-provider-usage-resets="">
					<span className={styles.subHeading}>{t("resetsHeading")}</span>
					<div className={styles.grantList}>
						<div className={styles.grantRow}>
							<strong>
								{provider.resets.availableCount > 0
									? t("resetsAvailable", provider.resets.availableCount)
									: t("resetsNone")}
							</strong>
							{provider.resets.cooldownUntil != null && provider.resets.cooldownUntil > nowMs ? (
								<span className={styles.metaText}>
									Cooldown {formatCountdown(provider.resets.cooldownUntil, nowMs)}
								</span>
							) : null}
						</div>
						{provider.resets.grants
							.filter((g) => g.count > 0 || g.usableNow === true)
							.map((grant) => (
								<div className={styles.grantRow} key={grant.id}>
									<span>
										{grant.label} ({grant.kind}) × {grant.count}
									</span>
									<span className={styles.metaText}>
										{grant.expiresAt != null
											? `Expires ${formatResetTime(grant.expiresAt, nowMs)}`
											: (grant.unavailableReason ?? (grant.usableNow === true ? "Ready" : ""))}
									</span>
								</div>
							))}
					</div>
				</div>
			) : null}

			{provider.resetError !== null ? (
				<span className={styles.metaText} data-provider-usage-reset-error="">
					{provider.resetError.message}
				</span>
			) : null}

			{provider.fetchedAt !== null ? (
				<span className={styles.metaText}>{t("updatedAt", formatAge(provider.fetchedAt, nowMs))}</span>
			) : null}
			{linked ? (
				<section className={styles.subSection} data-provider-usage-linked="">
					<span className={styles.subHeading}>{linked.label}</span>
					{linked.error ? (
						<span className={styles.metaText}>
							{linked.status === "stale" ? `${t("staleBanner")}: ` : null}
							{linked.error.message}
						</span>
					) : null}
					<div className={styles.windows}>
						{linked.windows.map((win) => (
							<WindowBar key={win.id} nowMs={nowMs} win={win} />
						))}
					</div>
					{linked.fetchedAt !== null ? (
						<span className={styles.metaText}>{t("updatedAt", formatAge(linked.fetchedAt, nowMs))}</span>
					) : null}
				</section>
			) : null}
		</article>
	);
}

function WindowBar({ win, nowMs }: { readonly win: QuotaWindow; readonly nowMs: number }) {
	const { t } = useMessages(messages);
	if (win.resetsAt !== null && win.resetsAt <= nowMs) {
		return (
			<div className={styles.windowRow} data-provider-usage-window={win.id}>
				<span className={styles.windowLabel}>{win.label}</span>
				<span className={styles.metaText}>{t("awaitingRefresh")}</span>
			</div>
		);
	}
	const severity = windowSeverity(win);
	const remainingPct = win.remainingPercent;
	const fillWidth = remainingPct === null ? 0 : Math.max(0, Math.min(100, remainingPct));

	return (
		<div className={styles.windowRow} data-provider-usage-window={win.id}>
			<div className={styles.windowTop}>
				<span className={styles.windowLabel}>{win.label}</span>
				<span className={styles.windowPct} data-severity={severity}>
					{remainingPct === null ? "—" : t("remaining", formatPercent(remainingPct))}
				</span>
			</div>
			<div aria-hidden="true" className={styles.barTrack}>
				<div className={styles.barFill} data-severity={severity} style={{ width: `${fillWidth}%` }} />
			</div>
			{win.spend ? (
				<span className={styles.subValue} data-provider-usage-spend="">
					{`$${win.spend.used.toFixed(2)} of $${win.spend.limit.toFixed(2)} used · $${win.spend.remaining.toFixed(2)} left`}
				</span>
			) : null}
			{win.note ? (
				<span className={styles.metaText} data-provider-usage-note="">
					{win.note}
				</span>
			) : null}
			<div className={styles.windowSub}>
				<span>
					{win.limitReached === true
						? t("limitReached")
						: win.usedPercent !== null
							? t("used", formatPercent(win.usedPercent))
							: t("unknownWindow")}
				</span>
				{win.resetsAt !== null ? <span>{t("resetsIn", formatResetTime(win.resetsAt, nowMs))}</span> : null}
			</div>
		</div>
	);
}
