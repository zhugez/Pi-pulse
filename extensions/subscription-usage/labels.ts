
export function cap(s: string): string {
	return s ? s[0].toUpperCase() + s.slice(1) : s;
}

/**
 * Compact remaining-time label for a reset deadline, e.g. "~4h", "~20d",
 * "~<1m" once the window is about to flip. Never shows negative times.
 */
export function resetLabel(resetMs: number, now = Date.now()): string {
	if (!Number.isFinite(resetMs) || !Number.isFinite(now)) return "~?";
	const remain = resetMs - now;
	if (remain <= 60_000) return "~<1m";
	const m = Math.floor(remain / 60_000);
	if (m < 60) return `~${m}m`;
	const h = Math.floor(m / 60);
	if (h < 24) return `~${h}h`;
	const d = Math.floor(h / 24);
	if (d < 30) return `~${d}d`;
	return `~${Math.floor(d / 7)}w`;
}

/** `YYYY-MM-DD HH:MM UTC` for an epoch timestamp; `unknown time` if invalid. */
export function utcStamp(ms: number): string {
	if (!Number.isFinite(ms)) return "unknown time";
	try {
		return new Date(ms).toISOString().replace("T", " ").slice(0, 16) + " UTC";
	} catch {
		return "unknown time";
	}
}

/** `HH:MM GMT+7` (if today) or `MM-DD HH:MM GMT+7` in Vietnam timezone for an epoch timestamp. */
export function vnStamp(ms: number, now = Date.now()): string {
	if (!Number.isFinite(ms)) return "unknown time";
	try {
		const d = new Date(ms);
		const nowDate = new Date(now);
		const parts = new Intl.DateTimeFormat("en-CA", {
			timeZone: "Asia/Ho_Chi_Minh",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			hour12: false,
		}).formatToParts(d);
		const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
		const y = get("year");
		const m = get("month");
		const day = get("day");
		const h = get("hour");
		const min = get("minute");

		const nowParts = new Intl.DateTimeFormat("en-CA", {
			timeZone: "Asia/Ho_Chi_Minh",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
		}).formatToParts(nowDate);
		const nowGet = (type: string) => nowParts.find((p) => p.type === type)?.value ?? "";
		const nowY = nowGet("year");
		const nowM = nowGet("month");
		const nowDay = nowGet("day");

		if (y === nowY && m === nowM && day === nowDay) {
			return `${h}:${min} GMT+7`;
		}
		if (y === nowY) {
			return `${day}-${m} ${h}:${min} GMT+7`;
		}
		return `${day}-${m}-${y} ${h}:${min} GMT+7`;
	} catch {
		return utcStamp(ms);
	}
}

/** Compact Vietnam timestamp (`DD/MM HH:MM` or `HH:MM` if today) in `Asia/Ho_Chi_Minh`. */
export function vnShortStamp(ms: number, now = Date.now()): string {
	if (!Number.isFinite(ms)) return "??:??";
	try {
		const fmt = new Intl.DateTimeFormat("en-CA", {
			timeZone: "Asia/Ho_Chi_Minh",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			hour12: false,
		});
		const parts = fmt.formatToParts(new Date(ms));
		const nowParts = fmt.formatToParts(new Date(now));
		const get = (arr: Intl.DateTimeFormatPart[], t: string) =>
			arr.find((p) => p.type === t)?.value ?? "";
		const day = get(parts, "day");
		const m = get(parts, "month");
		const h = get(parts, "hour");
		const min = get(parts, "minute");
		const sameDay =
			get(parts, "year") === get(nowParts, "year") &&
			m === get(nowParts, "month") &&
			day === get(nowParts, "day");
		return sameDay ? `${h}:${min}` : `${day}/${m} ${h}:${min}`;
	} catch {
		return "??:??";
	}
}

// Catppuccin Mocha 24-bit TrueColor palette (https://catppuccin.com/palette/)
export const CTP = {
	rosewater: "245;224;220", // #f5e0dc
	flamingo:  "242;205;205", // #f2cdcd
	pink:      "245;194;231", // #f5c2e7
	mauve:     "203;166;247", // #cba6f7
	red:       "243;139;168", // #f38ba8
	maroon:    "235;160;172", // #eba0ac
	peach:     "250;179;135", // #fab387
	yellow:    "249;226;175", // #f9e2af
	green:     "166;227;161", // #a6e3a1
	teal:      "148;226;213", // #94e2d5
	sky:       "137;220;235", // #89dceb
	sapphire:  "116;199;236", // #74c7ec
	blue:      "137;180;250", // #89b4fa
	lavender:  "180;190;254", // #b4befe
	text:      "205;214;244", // #cdd6f4
	subtext0:  "166;173;200", // #a6adc8
	overlay1:  "127;132;156", // #7f849c
	surface2:  "88;91;112",   // #585b70
} as const;

export type CtpColor = keyof typeof CTP;

export function ctp(color: CtpColor, text: string): string {
	return `\x1b[22;38;2;${CTP[color]}m${text}\x1b[39m`;
}

export function isColorTheme(theme?: { fg(color: string, text: string): string }): boolean {
	return Boolean(theme && theme.fg("accent", "x") !== "x");
}

/** Match the DejaVu/Ponytail badge grammar across the dock. */
export function dockLabel(theme: { fg(color: string, text: string): string }, icon: string, name: string, enabled = false): string {
	const colored = isColorTheme(theme);
	const paint = (color: CtpColor, fallback: string, text: string) => colored ? ctp(color, text) : theme.fg(fallback, text);
	return `${paint(enabled ? "green" : "overlay1", enabled ? "success" : "dim", enabled ? "●" : "○")} ${paint("mauve", "accent", icon)} ${paint("subtext0", "muted", `${name}:`)}`;
}

export function ctpBandColor(safePercent: number): CtpColor {
	if (safePercent > 85) return "red";
	if (safePercent > 70) return "peach";
	if (safePercent > 50) return "yellow";
	if (safePercent > 25) return "teal";
	return "green";
}

export function providerCtpColor(providerId: string): CtpColor {
	if (providerId.includes("antigravity") || providerId.includes("gemini")) return "sapphire";
	if (providerId.includes("codex") || providerId.includes("openai")) return "green";
	if (providerId.includes("claude")) return "peach";
	if (providerId.includes("deepseek")) return "blue";
	return "teal";
}

export function usageBandColor(safePercent: number): string {
	if (safePercent > 85) return "error";
	if (safePercent > 60) return "warning";
	if (safePercent > 30) return "accent";
	return "success";
}
