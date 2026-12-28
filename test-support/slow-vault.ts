// Holds the next vault write (`secrets.put`) after it has stored its value under its shared Web Lock, until `answer()`
// is called. Lets concurrency tests deterministically interleave another operation mid-write without guessing delays.

export function slowVault() {
	const { locks } = navigator;
	const request = locks.request;
	const stored = Promise.withResolvers<void>();
	const answered = Promise.withResolvers<void>();
	const unpatch = () => {
		locks.request = request;
	};
	/** Restores `navigator.locks.request` and releases any held call so a failed test never hangs. */
	const restore = () => {
		unpatch();
		answered.resolve();
	};
	const held = async (name: string, options: LockOptions, use: (lock: Lock | null) => unknown) => {
		if (options.mode !== "shared") return request.call(locks, name, options, use);
		unpatch();
		const answer = await request.call(locks, name, options, use);
		stored.resolve();
		await answered.promise;
		return answer;
	};
	locks.request = held as typeof request;
	return { stored: stored.promise, answer: answered.resolve, restore };
}
