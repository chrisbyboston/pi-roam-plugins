// Runs work on one key one after another, so what looks and then makes finds what an earlier press made.

export type OneAtATime = <T>(key: string, work: () => Promise<T>) => Promise<T>;

/** Work of one key waits for the work before it, whether that failed or not; other keys' work doesn't. */
export function oneAtATime(): OneAtATime {
	const last = new Map<string, Promise<unknown>>();
	return (key, work) => {
		const run = (last.get(key) ?? Promise.resolve()).then(work);
		const settled = run.then(
			() => undefined,
			() => undefined,
		);
		last.set(key, settled);
		void settled.then(() => {
			if (last.get(key) === settled) last.delete(key);
		});
		return run;
	};
}
