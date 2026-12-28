// A value a coming render knows, awaited by a call already under way.

import { awaitWithContext, type Context } from "@earendil-works/pi-roam/v1";
import { useCallback, useLayoutEffect, useRef } from "react";

/** Waits until a render knows `value`. */
export function useWhenKnown<T>(value: T | undefined): (context: Context) => Promise<T> {
	const latest = useRef(value);
	const waiting = useRef(new Set<() => void>());
	useLayoutEffect(() => {
		latest.current = value;
		if (value !== undefined) for (const wake of waiting.current) wake();
	}, [value]);
	return useCallback(async (context: Context) => {
		while (latest.current === undefined) {
			const { promise, resolve } = Promise.withResolvers<void>();
			waiting.current.add(resolve);
			await awaitWithContext(promise, context).finally(() => waiting.current.delete(resolve));
		}
		return latest.current;
	}, []);
}
