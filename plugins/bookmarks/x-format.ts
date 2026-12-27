// Times and counts as X writes them.

const HOUR = 3_600_000;

/** When a post was made, in a feed read at `now`: `45s`, `12m`, `5h`, then `Dec 20`, and with another year `Dec 20, 2025`. */
export function shortTime(at: number, now: number, locale: string | undefined): string {
	const ago = Math.max(0, now - at);
	if (ago < 60_000) return `${Math.floor(ago / 1000)}s`;
	if (ago < HOUR) return `${Math.floor(ago / 60_000)}m`;
	if (ago < 24 * HOUR) return `${Math.floor(ago / HOUR)}h`;
	const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
	return new Intl.DateTimeFormat(locale, {
		month: "short",
		day: "numeric",
		...(sameYear ? {} : { year: "numeric" }),
	}).format(at);
}

/** When a post was made, on its own page: `2:03 PM · Dec 20, 2026`. */
export function longTime(at: number, locale: string | undefined): string {
	const time = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(at);
	const day = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", year: "numeric" }).format(at);
	return `${time} · ${day}`;
}

/** A count: `987`, `1.2K`, `3.4M`. */
export function shortCount(count: number, locale: string | undefined): string {
	return new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }).format(count);
}
