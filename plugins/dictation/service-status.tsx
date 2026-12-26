// How the speech service is, in words: for the microphone's options and the service's settings.

import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useState } from "react";
import type { Failure, ServiceStatus } from "./contract.ts";
import styles from "./dictation.module.css";
import { messages } from "./messages.ts";
import { serviceStatus } from "./page-requests.ts";

/** What a failure says to the person. */
export function useFailureWords(): (failure: Failure) => string {
	const { t } = useMessages(messages);
	return useCallback(
		({ failed, detail }) => (failed === "service" && detail !== undefined ? t("serviceSaid", detail) : t(failed)),
		[t],
	);
}

/** Asks the service how it is, again whenever `of` changes, and says so. */
export function ServiceLine({ of }: { readonly of?: string }) {
	const { t } = useMessages(messages);
	const words = useFailureWords();
	const [status, setStatus] = useState<ServiceStatus>();
	// biome-ignore lint/correctness/useExhaustiveDependencies: `of` is what the answer depends on, on the server.
	useEffect(() => {
		const asking = new AbortController();
		setStatus(undefined);
		serviceStatus(asking.signal).then(setStatus, () => {});
		return () => asking.abort();
	}, [of]);
	const state = status === undefined ? "checking" : "failed" in status ? status.failed : "ready";
	return (
		<span className={styles.status} data-dictation-status={state}>
			{status === undefined ? t("checking") : "failed" in status ? words(status) : t("ready", status.terms)}
		</span>
	);
}
