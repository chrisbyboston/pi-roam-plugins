import type { LinkedReader } from "./adapters/types.ts";
import type { ProviderDescriptor, UsageCache } from "./cache.ts";
import type { LinkedUsage } from "./contract.ts";

/** Same permission boundary as the primary reading, but independent freshness, failures and backoff. */
export async function readLinkedUsage(
	reader: LinkedReader,
	desc: ProviderDescriptor,
	cache: UsageCache,
	dataDir: string,
	signal: AbortSignal,
	force?: boolean,
): Promise<LinkedUsage | undefined> {
	if (!(await reader.isBound(dataDir, desc.provider))) {
		cache.delete(desc.provider);
		return undefined;
	}
	const { status, windows, error, fetchedAt } = await cache.getOrFetch(
		desc,
		{ force, scope: reader.label },
		async () => ({ tokenFingerprint: "", result: await reader.fetch(signal) }),
	);
	return { label: reader.label, status, windows, error, fetchedAt };
}
