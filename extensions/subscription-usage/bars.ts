import {
	normalizePercent,
	type UsageBalance,
} from "./data.ts";
import { BAR_CELLS } from "./core.ts";
import type { UsageStyle } from "./core.ts";
import { resetLabel, ctp, isColorTheme, ctpBandColor, usageBandColor } from "./labels.ts";
import type { CtpColor } from "./labels.ts";

/** Build a single bar segment: filled/empty cells + percent + reset countdown. */
export function bar(
	percent: number,
	resets: Record<string, number> | undefined,
	key: string,
	theme: { fg(color: string, text: string): string },
	now = Date.now(),
): string {
	const safePercent = normalizePercent(percent) ?? 0;
	const filled = Math.round((safePercent / 100) * BAR_CELLS);
	const empty = BAR_CELLS - filled;
	const useCtp = isColorTheme(theme);
	const band = ctpBandColor(safePercent);
	const color = usageBandColor(safePercent);
	const filledPart =
		filled > 0
			? useCtp
				? ctp(band, "█".repeat(filled))
				: theme.fg(color, "█".repeat(filled))
			: "";
	const emptyPart =
		empty > 0
			? useCtp
				? ctp("surface2", "░".repeat(empty))
				: theme.fg("dim", "░".repeat(empty))
			: "";
	const pctPart = useCtp ? ctp(band, `${safePercent}%`) : theme.fg(color, `${safePercent}%`);
	let out = `${filledPart}${emptyPart}  ${pctPart}`;
	const r = resets?.[key];
	if (typeof r === "number" && Number.isFinite(r)) {
		const lbl = resetLabel(r, now);
		out += ` ${useCtp ? ctp("subtext0", lbl) : theme.fg("muted", lbl)}`;
	}
	return out;
}

/**
 * One window rendered per style: `bar()` output for "bars", a bare
 * colorized percentage for "percent" — both with the reset countdown.
 */
export function windowSegment(
	percent: number,
	resets: Record<string, number> | undefined,
	key: string,
	theme: { fg(color: string, text: string): string },
	style: UsageStyle,
	now = Date.now(),
): string {
	if (style === "percent") {
		const safePercent = normalizePercent(percent) ?? 0;
		const useCtp = isColorTheme(theme);
		const band = ctpBandColor(safePercent);
		const color = usageBandColor(safePercent);
		let out = useCtp ? ctp(band, `${safePercent}%`) : theme.fg(color, `${safePercent}%`);
		const r = resets?.[key];
		if (typeof r === "number" && Number.isFinite(r)) {
			const lbl = resetLabel(r, now);
			out += ` ${useCtp ? ctp("subtext0", lbl) : theme.fg("muted", lbl)}`;
		}
		return out;
	}
	return bar(percent, resets, key, theme, now);
}

/** Label + separator + segment, e.g. `R: █░░░░░ 42% ~4h` or `R 42% ~4h`. */
export function labeledWindow(
	label: string,
	percent: number,
	resets: Record<string, number> | undefined,
	key: string,
	theme: { fg(color: string, text: string): string },
	style: UsageStyle,
	now = Date.now(),
): string {
	const sep = style === "percent" ? " " : ": ";
	const lbl = isColorTheme(theme) ? ctp("lavender", label) : theme.fg("accent", label);
	return `${lbl}${sep}${windowSegment(percent, resets, key, theme, style, now)}`;
}

/** Join window segments with a dim middot (footer collapses runs of spaces). */
export function joinParts(
	parts: string[],
	theme: { fg(color: string, text: string): string },
): string {
	const dot = isColorTheme(theme) ? ctp("overlay1", "·") : theme.fg("dim", "·");
	return parts.join(` ${dot} `);
}

/** Plain (theme-free) bar cells for the detailed `/usage` readout. */
export function detailBar(percent: number): string {
	const safePercent = normalizePercent(percent) ?? 0;
	const filled = Math.round((safePercent / 100) * BAR_CELLS);
	return "█".repeat(filled) + "░".repeat(BAR_CELLS - filled);
}

/** Preferred window order for the detailed readout; unknown keys sort alphabetically after. */
export const DETAIL_WINDOW_ORDER = [
	"5h",
	"rolling",
	"daily",
	"gemini-5h",
	"3p-5h",
	"weekly",
	"7d",
	"gemini-weekly",
	"3p-weekly",
	"monthly",
] as const;

export function detailWindowOrder(key: string): number {
	const idx = (DETAIL_WINDOW_ORDER as readonly string[]).indexOf(key);
	return idx === -1 ? Number.MAX_SAFE_INTEGER : idx;
}

/** Compact age label for `fetchedAt`, e.g. "just now", "5m ago", "3h ago". */
export function fetchAgeLabel(fetchedAt: number, now = Date.now()): string {
	if (!Number.isFinite(fetchedAt) || !Number.isFinite(now)) return "unknown age";
	const age = now - fetchedAt;
	if (age < 0) return "just now";
	if (age < 60_000) return "just now";
	const m = Math.floor(age / 60_000);
	if (m < 60) return `${m}m ago`;
	const h = Math.floor(m / 60);
	if (h < 48) return `${h}h ago`;
	const d = Math.floor(h / 24);
	return `${d}d ago`;
}

export const CURRENCY_SYMBOLS: Record<string, string> = {
	USD: "$",
	CNY: "¥",
	EUR: "€",
	GBP: "£",
	JPY: "¥",
};

/** Compact balance label, e.g. `$12.34`, or `12.34 SGD` for unknown currencies. */
export function formatBalance(balance: UsageBalance): string {
	const amount = balance.total.toFixed(2);
	const symbol = CURRENCY_SYMBOLS[balance.currency];
	return symbol ? `${symbol}${amount}` : `${amount} ${balance.currency}`;
}

/**
 * Full multi-line breakdown of every usage window for a provider.
 *
 * Used by the `/usage` command (plain text for `ctx.ui.notify`), unlike the
 * single-line widget `render()` which is theme-colored and limited to the
 * active model's pool. Shows per-window percent + bar + relative reset
 * countdown + absolute reset time, plus plan and freshness when known.
 */
export function detailColoredBar(
	percent: number,
	c: (color: CtpColor, text: string) => string,
): string {
	const safe = normalizePercent(percent) ?? 0;
	const filled = Math.round((safe / 100) * BAR_CELLS);
	const empty = BAR_CELLS - filled;
	const band = ctpBandColor(safe);
	const f = filled > 0 ? c(band, "█".repeat(filled)) : "";
	const e = empty > 0 ? c("surface2", "░".repeat(empty)) : "";
	return `${f}${e}`;
}

export function shortWindowKey(key: string): string {
	if (key === "3p-5h" || key === "gemini-5h" || key === "deepseek-5h" || key === "5h") return "5h";
	if (key === "3p-weekly" || key === "gemini-weekly" || key === "weekly" || key === "7d") return "W ";
	if (key === "daily") return "1d";
	if (key === "monthly") return "1m";
	if (key === "rolling") return "R ";
	return key;
}
