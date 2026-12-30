import { visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { boxTitle, CHARM, renderStatusBox, type PanelTheme } from "../shared/ui/index.ts";
import { ctp, isColorTheme } from "./labels.ts";
import type { CtpColor } from "./labels.ts";

export type ModelHealth = { ok?: boolean; elapsed?: number; checkedAt?: number };

/** Health and session rows share a quiet label gutter. Details remain in /usage. */
export function renderModelHealth(
	health: ReadonlyMap<string, ModelHealth>,
	theme: { fg(color: string, text: string): string },
	width: number,
	telemetry: SessionTelemetry = {},
): string[] {
	if (width < 1 || (!health.size && !telemetry.compact && !telemetry.fast)) return [];
	const aliases: Record<string, string> = {
		"meoai/deepseek/deepseek-v4.1-flash-1017": "Flash-1017",
		"meoai/deepseek/deepseek-v4.1-flash-1017-jb": "Flash-1017-jb",
		"meoai/deepseek/deepseek-v4.1-flash-1214": "Flash-1214",
		"meoai/deepseek/deepseek-v4.1-flash-1214-jb": "Flash-1214-jb",
		"meoai/z-ai/glm-5.3-flash": "GLM",
		"meoai/z-ai/glm-5.3-flash-jb": "GLM-jb",
		"museapi/muse-spark-1.3": "Spark",
		"xingchiapi/gpt-6.1-sol": "Sol",
		"xingchiapi/gpt-6-astra": "Astra",
	};
	const vivid = isColorTheme(theme) && (!("appearance" in theme) || theme.appearance !== "light");
	const paint = (color: CtpColor, fallback: string, text: string) => vivid ? ctp(color, text) : theme.fg(fallback, text);
	const clean = (value: string) => value.replace(/\p{Cc}/gu, " ");
	const entries = [...health].map(([key, result]) => {
		const slash = key.indexOf("/");
		return { provider: clean(key.slice(0, slash)), id: clean(key.slice(slash + 1)), label: aliases[key] ?? clean(key.slice(slash + 1)), result };
	});
	const items = entries.map((entry) => {
		const { provider, id, result } = entry;
		const label = entries.some((other) => other !== entry && other.provider === provider && other.label === entry.label) ? id : entry.label;
		const state = result.ok === undefined ? "○" : result.ok ? "✓" : "!";
		const color = result.ok === undefined ? "muted" : result.ok ? "success" : "warning";
		const timing = result.ok === true && result.elapsed !== undefined
			? theme.fg("muted", " " + (result.elapsed < 100 ? result.elapsed + "ms" : (result.elapsed / 1000).toFixed(1) + "s")) : "";
		return theme.fg("muted", (provider === "xingchiapi" ? "xingchi" : provider === "museapi" ? "muse" : provider) + "/") + paint(result.ok === false ? "peach" : provider === "meoai" || provider === "museapi" ? "sky" : provider === "xingchiapi" ? "lavender" : "text", result.ok === false ? "warning" : "accent", label) + " " + theme.fg(color, state) + timing;
	});
	const sections: [string, string[]][] = items.length ? [["health", items]] : [];
	const session: string[] = [];
	if (telemetry.compact) {
		const { tokens, limit, contextWindow } = telemetry.compact;
		const threshold = Number((limit / contextWindow * 100).toFixed(1));
		const remaining = tokens === null ? "usage pending ○" : tokens > limit ? "Ready !"
			: "in " + new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(limit - tokens + 1).replace("K", "k");
		const near = tokens !== null && tokens >= limit * 0.9;
		session.push(paint("teal", "accent", "compact ") + paint(near ? "peach" : "teal", near ? "warning" : "accent", remaining) + theme.fg("muted", " (" + threshold + "%)"));
	}
	if (telemetry.fast) {
		const enabled = telemetry.fast === "on";
		session.push(theme.fg("muted", "fast ") + theme.fg(enabled ? "success" : "muted", enabled ? "●" : telemetry.fast === "off" ? "○" : "—"));
	}
	if (session.length) sections.push(["session", session]);
	const rows: string[] = [];
	for (const [label, values] of sections) {
		let line = paint(label === "health" ? "sapphire" : "teal", "accent", label.padEnd(7)) + "  ";
		let populated = false;
		for (const value of values) {
			const joined = line + (populated ? "   " : "") + value;
			if (visibleWidth(joined) <= width) { line = joined; populated = true; continue; }
			if (populated) rows.push(line);
			const indent = visibleWidth(value) + 9 <= width ? "         " : "";
			const wrapped = wrapTextWithAnsi(populated ? indent + value : joined, width);
			rows.push(...wrapped.slice(0, -1));
			line = wrapped.at(-1) ?? "";
			populated = true;
		}
		if (line) rows.push(...wrapTextWithAnsi(line, width));
	}
	return rows;
}

export interface SessionTelemetry {
	compact?: { tokens: number | null; limit: number; contextWindow: number };
	fast?: "on" | "off" | "n/a";
}

/** The dock widget: one charm-marked line when everything fits on it, otherwise a box. */
export function renderTelemetryDock(
	health: ReadonlyMap<string, ModelHealth>,
	theme: PanelTheme,
	width: number,
	telemetry: SessionTelemetry,
): string[] {
	const rowsAt = (inner: number) => renderModelHealth(health, theme, inner, telemetry);
	const rows = rowsAt(width - 2);
	if (rows.length === 1) return [`${theme.fg("borderAccent", CHARM.flower)} ${rows[0]}`];
	return renderStatusBox(boxTitle(CHARM.flower, "telemetry", theme), rowsAt, width, theme);
}

export function renderSessionTelemetry(
	state: SessionTelemetry,
	theme: { fg(color: string, text: string): string },
	width: number,
): string[] {
	return renderModelHealth(new Map(), theme, width, state);
}
