// Workflows side pane: lists the session's workflow runs, each step with its state and exact revisions,
// a button to open each step's subagent tab, CI results with evidence, review findings, what needs you
// (with an inline Inbox request form), and a Stop button. Plain and readable on phone and desktop.

import { Button } from "@earendil-works/elanor-react";
import type { RequestId } from "@earendil-works/pi-roam/v1";
import { ErrorLine, useAction, useHeld, useMessages, useRequest } from "@earendil-works/pi-roam/v1/web";
import { type SidePartProps, useOpenConversation } from "@earendil-works/pi-roam/v1/web/transcript";
import { WorkflowRuns, type WorkflowRunView, type WorkflowStepView } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./workflows.module.css";

const RUNS_READ = ["runs"] as const;

function shortRevision(revision: string): string {
	const at = revision.indexOf("@");
	if (at >= 0) return `${revision.slice(0, at)}@${revision.slice(at + 1, at + 13)}`;
	return revision.length > 12 ? revision.slice(0, 12) : revision;
}

function statusClass(status: WorkflowRunView["status"]): string {
	switch (status) {
		case "running":
			return `${styles.badge} ${styles.badgeRunning}`;
		case "paused":
			return `${styles.badge} ${styles.badgePaused}`;
		case "finished":
			return `${styles.badge} ${styles.badgeDone}`;
		case "stopping":
		case "stopped":
			return `${styles.badge} ${styles.badgeFailed}`;
	}
}

function stepClass(state: WorkflowStepView["state"]): string {
	switch (state) {
		case "running":
			return `${styles.badge} ${styles.badgeRunning}`;
		case "paused":
			return `${styles.badge} ${styles.badgePaused}`;
		case "done":
			return `${styles.badge} ${styles.badgeDone}`;
		case "failed":
			return `${styles.badge} ${styles.badgeFailed}`;
		case "pending":
			return styles.badge;
	}
}

export function WorkflowsPaneView({ session }: SidePartProps<undefined>) {
	const { t } = useMessages(messages);
	const held = useHeld(WorkflowRuns, { session }, RUNS_READ);
	const openConversation = useOpenConversation();

	if (held.kind === "loading") {
		return (
			<div className={styles.pane} data-workflows-pane="">
				<div className={styles.empty}>{t("paneTitle")}…</div>
			</div>
		);
	}
	if (held.kind === "failed" || held.kind === "unavailable") {
		return (
			<div className={styles.pane} data-workflows-pane="">
				<ErrorLine text={held.kind === "failed" ? held.error : held.why} />
			</div>
		);
	}

	const { runs } = held.held.data;
	return (
		<div className={styles.pane} data-workflows-pane="">
			{runs.length === 0 ? (
				<div className={styles.empty} data-workflows-empty="">
					{t("emptyRuns")}
				</div>
			) : (
				runs.map((run) => (
					<RunCard
						key={run.id}
						onOpenConversation={openConversation}
						run={run}
						stop={held.held.can.stop}
						watched={held.held}
					/>
				))
			)}
		</div>
	);
}

function RunCard({
	run,
	stop,
	watched,
	onOpenConversation,
}: {
	readonly run: WorkflowRunView;
	readonly stop: { readonly stopRun: (args: { run: string }, ctx: never) => Promise<unknown> } | undefined;
	readonly watched: Parameters<typeof useAction>[0];
	readonly onOpenConversation: ReturnType<typeof useOpenConversation>;
}) {
	const { t } = useMessages(messages);
	const action = useAction(watched);
	const active = run.status === "running" || run.status === "paused" || run.status === "stopping";
	const statusLabel =
		run.status === "running"
			? t("statusRunning")
			: run.status === "paused"
				? t("statusPaused")
				: run.status === "stopping"
					? t("statusStopping")
					: run.status === "stopped"
						? t("statusStopped")
						: t("statusFinished");

	return (
		<article className={styles.runCard} data-workflows-run={run.id} data-workflows-status={run.status}>
			<div className={styles.runHeader}>
				<div className={styles.runTitleRow}>
					<span className={styles.runId}>{run.name ? `${run.id} · ${run.name}` : run.id}</span>
					<span className={statusClass(run.status)} data-workflows-run-status={run.id}>
						{statusLabel}
					</span>
				</div>
				{active && stop !== undefined ? (
					<Button
						data-workflows-stop={run.id}
						disabled={action.pending || run.status === "stopping"}
						hierarchy="secondary"
						onClick={() => {
							void action.run((ctx) => stop.stopRun({ run: run.id }, ctx as never));
						}}
					>
						{action.pending || run.status === "stopping" ? t("stoppingRun") : t("stopRun")}
					</Button>
				) : null}
			</div>

			<p className={styles.requestText} data-workflows-request={run.id}>
				{run.request}
			</p>
			<div className={styles.meta}>
				{run.description} · plan {run.planDigest.slice(0, 12)}
			</div>

			{run.paused !== null ? (
				<section className={styles.pauseBox} data-workflows-needs-you={run.id}>
					<h4 className={styles.sectionHeading}>{t("needsYou")}</h4>
					{run.paused.request !== null ? (
						<InlinePauseRequest
							cause={run.paused.cause}
							reason={run.paused.reason}
							request={run.paused.request}
							step={run.paused.step}
						/>
					) : (
						<>
							<div className={styles.meta}>{t("pauseStepLabel", run.paused.step, run.paused.cause)}</div>
							<p className={styles.requestText}>{run.paused.reason}</p>
						</>
					)}
				</section>
			) : null}

			{run.artifacts.length > 0 ? (
				<section className={styles.section} data-workflows-artifacts={run.id}>
					<h4 className={styles.sectionHeading}>{t("artifactsHeading")}</h4>
					<div className={styles.revisions}>
						{run.artifacts.map((art) => (
							<span className={styles.revisionChip} key={art.name} title={art.revision}>
								{art.name}: {shortRevision(art.revision)} ({art.step})
							</span>
						))}
					</div>
				</section>
			) : null}

			<section className={styles.section} data-workflows-steps={run.id}>
				<h4 className={styles.sectionHeading}>{t("stepsHeading")}</h4>
				<ol className={styles.stepList}>
					{run.steps.map((step) => {
						const stateLabel =
							step.state === "running"
								? t("stepRunning")
								: step.state === "done"
									? t("stepDone")
									: step.state === "paused"
										? t("stepPaused")
										: step.state === "failed"
											? t("stepFailed")
											: t("stepPending");
						const revEntries = Object.entries(step.revisions);
						return (
							<li className={styles.stepRow} data-workflows-step={`${run.id}:${step.name}`} key={step.name}>
								<div className={styles.stepTop}>
									<div className={styles.stepNameGroup}>
										<span className={styles.stepName}>{step.name}</span>
										<span className={styles.meta}>{step.role ?? step.action ?? step.kind}</span>
										<span className={stepClass(step.state)}>{stateLabel}</span>
									</div>
									{step.conversation !== undefined && onOpenConversation !== undefined ? (
										<Button
											data-workflows-open-agent={`${run.id}:${step.name}`}
											hierarchy="secondary"
											onClick={() => onOpenConversation(step.conversation!)}
										>
											{step.agentName ?? t("openAgent")}
										</Button>
									) : null}
								</div>
								{revEntries.length > 0 ? (
									<div className={styles.revisions}>
										{revEntries.map(([art, rev]) => (
											<span className={styles.revisionChip} key={art} title={rev}>
												{art}: {shortRevision(rev)}
											</span>
										))}
									</div>
								) : null}
								{step.summary ? <p className={styles.stepSummary}>{step.summary}</p> : null}
							</li>
						);
					})}
				</ol>
			</section>

			{run.ci.length > 0 ? (
				<section className={styles.section} data-workflows-ci={run.id}>
					<h4 className={styles.sectionHeading}>{t("ciHeading")}</h4>
					{run.ci.map((item) => (
						<div className={styles.stepRow} key={`${item.step}-${item.turn}`}>
							<div className={styles.stepTop}>
								<div className={styles.stepNameGroup}>
									<span className={styles.stepName}>{item.step}</span>
									<span
										className={
											item.verdict === "pass"
												? `${styles.badge} ${styles.badgeDone}`
												: `${styles.badge} ${styles.badgeFailed}`
										}
									>
										{item.verdict === "pass" ? t("verdictPass") : t("verdictFail")}
									</span>
									{item.commit ? (
										<span className={styles.revisionChip} title={item.commit}>
											{shortRevision(item.commit)}
										</span>
									) : null}
								</div>
							</div>
							<p className={styles.stepSummary}>{item.summary}</p>
							{item.evidence ? <pre className={styles.evidenceBlock}>{item.evidence}</pre> : null}
						</div>
					))}
				</section>
			) : null}

			{run.reviews.length > 0 ? (
				<section className={styles.section} data-workflows-reviews={run.id}>
					<h4 className={styles.sectionHeading}>{t("reviewsHeading")}</h4>
					{run.reviews.map((rev) => (
						<div className={styles.stepRow} key={`${rev.step}-${rev.turn}`}>
							<div className={styles.stepTop}>
								<div className={styles.stepNameGroup}>
									<span className={styles.stepName}>{rev.role}</span>
									<span
										className={
											rev.verdict === "pass"
												? `${styles.badge} ${styles.badgeDone}`
												: `${styles.badge} ${styles.badgeFailed}`
										}
									>
										{rev.verdict === "pass" ? t("verdictPass") : t("verdictFail")}
									</span>
									{Object.entries(rev.revisions).map(([art, sha]) => (
										<span className={styles.revisionChip} key={art} title={sha}>
											{art}: {shortRevision(sha)}
										</span>
									))}
								</div>
							</div>
							<p className={styles.stepSummary}>{rev.summary}</p>
						</div>
					))}
				</section>
			) : null}

			{run.releaseReport ? (
				<section className={styles.section}>
					<h4 className={styles.sectionHeading}>{t("releaseHeading")}</h4>
					<p className={styles.stepSummary}>{run.releaseReport}</p>
				</section>
			) : null}

			<ErrorLine text={action.error} />
		</article>
	);
}

function InlinePauseRequest({
	request,
	step,
	cause,
	reason,
}: {
	readonly request: RequestId;
	readonly step: string;
	readonly cause: string;
	readonly reason: string;
}) {
	const { t } = useMessages(messages);
	const state = useRequest(request);
	const form = state.renderForm();
	if (form !== null) return <>{form}</>;
	return (
		<>
			<div className={styles.meta}>{t("pauseStepLabel", step, cause)}</div>
			<p className={styles.requestText}>{reason}</p>
		</>
	);
}
