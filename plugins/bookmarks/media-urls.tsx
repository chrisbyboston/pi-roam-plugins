// A media element can't send Pi's authorization header. Ask through the page's account for a URL that signs in for
// just that file. Share it across this view (including the same avatar in multiple posts) but never store it in a post.

import { useAction } from "@earendil-works/pi-roam/v1/web";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import type { HeldAccount } from "./account.ts";

type Resolve = (address: string) => Promise<string | undefined>;
const Resolver = createContext<Resolve | undefined>(undefined);

export function MediaUrls({
	read,
	children,
}: {
	readonly read: HeldAccount["can"]["read"];
	readonly children: ReactNode;
}) {
	const { overlap } = useAction(read);
	const resolve = useMemo<Resolve | undefined>(() => {
		if (!read) return undefined;
		const urls = new Map<string, Promise<string | undefined>>();
		return (address: string) => {
			const cached = urls.get(address);
			if (cached) return cached;
			const url = overlap((ctx) => read.mediaUrl({ address }, ctx)).then((answer) => {
				if (answer.kind === "done" && answer.value !== null) return answer.value;
				urls.delete(address);
				return undefined;
			});
			urls.set(address, url);
			return url;
		};
	}, [read, overlap]);
	return <Resolver value={resolve}>{children}</Resolver>;
}

/** Drop a late answer if the element left, the file changed, or the reader lost access. */
export function useMediaSrc(address: string | undefined): string | undefined {
	const resolve = useContext(Resolver);
	const [loaded, setLoaded] = useState<{ resolve: Resolve; address: string; url: string }>();
	useEffect(() => {
		if (!resolve || !address) return;
		let current = true;
		void resolve(address).then((url) => {
			if (current && url) setLoaded({ resolve, address, url });
		});
		return () => {
			current = false;
		};
	}, [resolve, address]);
	return loaded && loaded.resolve === resolve && loaded.address === address ? loaded.url : undefined;
}
