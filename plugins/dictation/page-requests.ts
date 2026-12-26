// What the page asks this plugin's routes, signed in as its person.

import { PAGE_SIGN_IN_STORAGE, SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { type Dictated, type Failure, type ServiceStatus, STATUS_PATH, TRANSCRIBE_PATH } from "./contract.ts";

/** `recording` as text; `query` as the route takes it. */
export const dictated = (recording: Blob, query: URLSearchParams, signal: AbortSignal): Promise<Dictated> =>
	ask(`${TRANSCRIBE_PATH}?${query}`, { method: "POST", body: recording, signal });

/** Whether the speech service answers. */
export const serviceStatus = (signal: AbortSignal): Promise<ServiceStatus> => ask(STATUS_PATH, { signal });

/** Rejects only once `request`'s signal aborts. */
async function ask<T>(path: string, request: RequestInit & { readonly signal: AbortSignal }): Promise<T | Failure> {
	const token = sessionStorage.getItem(PAGE_SIGN_IN_STORAGE) ?? localStorage.getItem(SIGN_IN_STORAGE);
	try {
		const response = await fetch(path, { ...request, headers: { Authorization: `Bearer ${token}` } });
		if (response.status === 413) return { failed: "tooLong" };
		// The route's own answer, in the shape it declares.
		return response.ok ? ((await response.json()) as T) : { failed: "service" };
	} catch {
		request.signal.throwIfAborted();
		return { failed: "unreachable" };
	}
}
