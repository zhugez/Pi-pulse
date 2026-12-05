import { visibleWidth } from "@earendil-works/pi-tui";
import {
	normalizePercent,
	normalizeUsageData,
	type UsageData,
} from "./data.ts";
import { BAR_CELLS } from "./core.ts";
import { resetLabel, vnStamp, vnShortStamp, ctp, isColorTheme, ctpBandColor, providerCtpColor } from "./labels.ts";
import type { CtpColor } from "./labels.ts";
import { detailBar, detailWindowOrder, fetchAgeLabel, formatBalance, detailColoredBar, shortWindowKey } from "./bars.ts";
import { deepSeekOffPeakDetail, formatDeepSeekPeakWindows, getDeepSeekPeakInfo, usesDeepSeekPeakPricing } from "./timing.ts";

export type FormatUsageOptions = {
	modelId?: string;
	fetchedAt?: number;
	now?: number;
	theme?: { fg(color: string, text: string): string };
	active?: boolean;
};

export function formatUsageDetails(data: UsageData, providerId: string, options: FormatUsageOptions = {}): string {
	const now = options.now ?? Date.now();
	const hasColor = isColorTheme(options.theme);
	const c = (color: CtpColor, text: string) => (hasColor ? ctp(color, text) : text);

	const normalized = normalizeUsageData(data);
	if (!normalized) return `${c('overlay1', providerId)}: ${c('surface2', 'no usage data')}`;

	if (hasColor) return renderCompactUsage({ normalized, providerId, options, now, c });
	return renderPlainUsage({ normalized, providerId, options, now, c });

}

/** Everything both renderers read, destructured to the names the bodies already use. */
export type UsageRenderContext = {
	normalized: UsageData;
	providerId: string;
	options: FormatUsageOptions;
	now: number;
	c: (color: CtpColor, text: string) => string;
};

export function renderCompactUsage({ normalized, providerId, options, now, c }: UsageRenderContext): string {
	const pColor = providerCtpColor(providerId);
	const isActive = Boolean(options.active || options.modelId);
	const leadIcon = isActive ? c('yellow', '⚡') : c(pColor, '◆');
	const sepPipe = c('surface2', ' │ ');

	// Antigravity reports separate gemini-* and 3p-* (Claude/GPT) pools. For the
	// active model show only its pool; otherwise show both with pool-tagged labels.
	const poolPrefix = options.modelId ? (/claude|gpt/i.test(options.modelId) ? '3p-' : 'gemini-') : undefined;
	let poolFiltered = false;
	const selectPoolKeys = (keys: string[]): string[] => {
		if (!poolPrefix) return keys;
		const matched = keys.filter((k) => k.startsWith(poolPrefix));
		if (matched.length === 0) return keys;
		poolFiltered = true;
		return matched;
	};
	const windowLabel = (key: string): string => {
		if (!poolFiltered) {
			if (key === 'gemini-5h') return 'G·5h';
			if (key === 'gemini-weekly') return 'G·W ';
			if (key === '3p-5h') return '3P·5h';
			if (key === '3p-weekly') return '3P·W ';
		}
		return shortWindowKey(key);
	};
	const poolTag = (): { plain: string; colored: string } => {
		if (!poolFiltered) return { plain: '', colored: '' };
		const name = poolPrefix === '3p-' ? 'Claude/GPT pool' : 'Gemini pool';
		return { plain: ` • ${name}`, colored: `${c('overlay1', ' • ')}${c('teal', name)}` };
	};

	const renderCompactHeader = (metaPlain: string, metaColored: string): string => {
		const hasFresh =
			typeof options.fetchedAt === 'number' && Number.isFinite(options.fetchedAt) && options.fetchedAt > 0;
		const freshPlain = hasFresh ? ` ↻ ${fetchAgeLabel(options.fetchedAt!, now)}` : '';
		const ageMs = hasFresh ? Math.max(0, now - options.fetchedAt!) : 0;
		const ageColor: CtpColor = ageMs < 3_600_000 ? 'green' : ageMs < 12 * 3_600_000 ? 'yellow' : 'overlay1';
		const freshColored = hasFresh ? ` ${c(ageColor, `↻ ${fetchAgeLabel(options.fetchedAt!, now)}`)}` : '';
		const leftPlainLen = 2 + providerId.length + metaPlain.length;
		const targetWidth = 78;
		const ruleLen = Math.max(3, targetWidth - leftPlainLen - freshPlain.length - 1);
		const rule = ` ${c('surface2', '─'.repeat(ruleLen))}`;
		return `${leadIcon} ${c(pColor, providerId)}${metaColored}${rule}${freshColored}`;
	};

	const renderCompactCell = (
		key: string,
		percent: number,
		resets: Record<string, number> | undefined,
	): { text: string; width: number } => {
		const safe = normalizePercent(percent) ?? 0;
		const reset = resets?.[key];
		const hasReset = typeof reset === 'number' && Number.isFinite(reset);
		const expired = hasReset && reset <= now;
		const shownPct = expired ? 0 : safe;
		const band: CtpColor = expired ? 'overlay1' : ctpBandColor(safe);
		const cells = detailColoredBar(shownPct, c);
		const rawKey = windowLabel(key);
		const rawPct = `${shownPct}%`.padStart(4);
		const sKey = c('lavender', rawKey);
		const sPct = c(band, rawPct);
		if (hasReset) {
			const rawRel = expired ? 'done' : resetLabel(reset, now).padEnd(4);
			const rawAbs = `(${vnShortStamp(reset, now)})`;
			const rel = expired ? c('teal', rawRel) : c('yellow', rawRel);
			const abs = c(expired ? 'surface2' : 'subtext0', rawAbs);
			const width = rawKey.length + 1 + BAR_CELLS + 1 + rawPct.length + 1 + rawRel.length + 1 + rawAbs.length;
			return { text: `${sKey} ${cells} ${sPct} ${rel} ${abs}`, width };
		}
		const width = rawKey.length + 1 + BAR_CELLS + 1 + rawPct.length;
		return { text: `${sKey} ${cells} ${sPct}`, width };
	};

	if (normalized.accounts && (normalized.accounts.length > 1 || providerId === 'codex-pool')) {
		const sortedAccounts = [...normalized.accounts].sort((a, b) => {
			if (a.active !== b.active) return a.active ? -1 : 1;
			if (a.cooldown !== b.cooldown) return a.cooldown ? 1 : -1;
			return a.id.localeCompare(b.id);
		});

		const maxIdLen = Math.max(...sortedAccounts.map((a) => (a.name ?? a.id).length));
		const badgeLabel = (a: (typeof sortedAccounts)[number]) =>
			(a.plan === 'self_serve_business_prolite' ? 'Business (Pro Lite)' : a.plan) ??
			(a.active ? 'active' : a.cooldown ? 'cooldown' : 'standby');
		const maxBadgeLen = Math.max(...sortedAccounts.map((a) => badgeLabel(a).length));

		const accountRows = sortedAccounts.map((acc) => {
			const stateColor: CtpColor = acc.active ? 'green' : acc.cooldown ? 'yellow' : 'sapphire';
			const rawIcon = acc.error ? '⚠' : acc.active ? '●' : acc.cooldown ? '⏳' : '○';
			const icon = c(stateColor, rawIcon);
			const idText = c(acc.active ? 'text' : 'subtext0', (acc.name ?? acc.id).padEnd(maxIdLen));
			const bRaw = badgeLabel(acc).padEnd(maxBadgeLen);
			const bColor: CtpColor = acc.plan === 'Ultra' ? 'pink' : acc.active ? 'green' : acc.cooldown ? 'yellow' : 'mauve';
			const badge = `${c('overlay1', '[')}${c(bColor, bRaw)}${c('overlay1', ']')}`;

			const keys = selectPoolKeys(Object.keys(acc.windows)).sort((a, b) => {
				const order = detailWindowOrder(a) - detailWindowOrder(b);
				return order !== 0 ? order : a.localeCompare(b);
			});
			const cells: { text: string; width: number }[] = acc.error
				? [{ text: c('yellow', acc.error), width: visibleWidth(acc.error) }]
				: [];
			for (const key of keys) {
				const percent = acc.windows[key];
				if (typeof percent !== 'number') continue;
				cells.push(renderCompactCell(key, percent, acc.resets));
			}
			return { prefix: `  ${icon} ${idText} ${badge}  `, cells };
		});

		const tag = poolTag();
		const metaPlain = ` (${normalized.accounts.length} pooled${options.modelId ? ` • ${options.modelId}` : ''}${tag.plain})`;
		const metaColored =
			`${c('overlay1', ' (')}${c('sky', `${normalized.accounts.length} pooled`)}` +
			(options.modelId ? `${c('overlay1', ' • ')}${c('flamingo', options.modelId)}` : '') +
			tag.colored +
			c('overlay1', ')');
		const lines: string[] = [renderCompactHeader(metaPlain, metaColored)];

		const colCount = Math.max(0, ...accountRows.map((r) => r.cells.length));
		const colWidths = Array.from({ length: colCount }, (_, colIdx) =>
			Math.max(0, ...accountRows.map((r) => r.cells[colIdx]?.width ?? 0)),
		);

		for (const row of accountRows) {
			const paddedCells = row.cells.map((cell, idx) =>
				idx < row.cells.length - 1 ? cell.text + ' '.repeat(Math.max(0, colWidths[idx] - cell.width)) : cell.text,
			);
			lines.push(`${row.prefix}${paddedCells.join(sepPipe)}`);
		}
		return lines.join('\n');
	}

	// Single-account compact dashboard block
	const keys = selectPoolKeys(Object.keys(normalized.windows)).sort((a, b) => {
		const order = detailWindowOrder(a) - detailWindowOrder(b);
		return order !== 0 ? order : a.localeCompare(b);
	});
	const metaPartsPlain: string[] = [];
	const metaPartsColored: string[] = [];
	if (normalized.plan) {
		metaPartsPlain.push(normalized.plan);
		metaPartsColored.push(c('pink', normalized.plan));
	}
	if (options.modelId) {
		metaPartsPlain.push(options.modelId);
		metaPartsColored.push(c('flamingo', options.modelId));
	}
	const singleTag = poolTag();
	const metaPlain = metaPartsPlain.length > 0 ? ` (${metaPartsPlain.join(' • ')}${singleTag.plain})` : '';
	const metaColored =
		metaPartsColored.length > 0
			? `${c('overlay1', ' (')}${metaPartsColored.join(c('overlay1', ' • '))}${singleTag.colored}${c('overlay1', ')')}`
			: '';
	const lines: string[] = [renderCompactHeader(metaPlain, metaColored)];

	const windowCells: string[] = [];
	for (const key of keys) {
		const percent = normalized.windows[key];
		if (typeof percent !== 'number') continue;
		windowCells.push(`${c('mauve', '•')} ${renderCompactCell(key, percent, normalized.resets).text}`);
	}
	if (typeof normalized.resetsLeft === 'number' && normalized.resetsLeft > 0) {
		const label = normalized.resetsLeft === 1 ? '1 reset left' : `${normalized.resetsLeft} resets left`;
		windowCells.push(c('green', `↻ ${label}`));
	}
	if (normalized.balance) {
		windowCells.push(`${c('lavender', 'bal')} ${c('green', formatBalance(normalized.balance))}`);
	}
	if (windowCells.length > 0) {
		lines.push(`  ${windowCells.join(sepPipe)}`);
	}
	if (usesDeepSeekPeakPricing(providerId, options.modelId)) {
		const peak = getDeepSeekPeakInfo(now);
		const tag = peak.isPeak ? `Peak hours ${resetLabel(peak.nextFlipMs, now)} left` : deepSeekOffPeakDetail(peak, now);
		lines.push(
			`  ${c('mauve', '•')} ${c('lavender', 'deepseek:')} ${c(peak.isPeak ? 'peach' : 'green', tag)}${sepPipe}${c('subtext0', formatDeepSeekPeakWindows(now))}`,
		);
	}
	return lines.join('\n');
}

export function renderPlainUsage({ normalized, providerId, options, now }: UsageRenderContext): string {
	// Plain-text format (unit tests & non-color environments)
	const renderWindowLine = (key: string, percent: number, resets: Record<string, number> | undefined) => {
		const safe = normalizePercent(percent) ?? 0;
		const cells = detailBar(safe);
		const paddedKey = key.padEnd(9);
		const paddedPct = `${safe}%`.padStart(4);
		const reset = resets?.[key];
		if (typeof reset === 'number' && Number.isFinite(reset)) {
			return `  \u2022 ${paddedKey} ${paddedPct} ${cells}  resets ${resetLabel(reset, now)} (${vnStamp(reset, now)})`;
		}
		return `  \u2022 ${paddedKey} ${paddedPct} ${cells}`;
	};

	if (normalized.accounts && (normalized.accounts.length > 1 || providerId === 'codex-pool')) {
		const poolLabel = ` (${normalized.accounts.length} accounts pooled)`;
		const headerModel = options.modelId ? ` \u2022 ${options.modelId}` : '';
		const lines: string[] = [`Subscription usage \u2014 ${providerId}${poolLabel}${headerModel}`];
		const sortedAccounts = [...normalized.accounts].sort((a, b) => {
			if (a.active !== b.active) return a.active ? -1 : 1;
			if (a.cooldown !== b.cooldown) return a.cooldown ? 1 : -1;
			return a.id.localeCompare(b.id);
		});

		for (const acc of sortedAccounts) {
			lines.push('');
			const icon = acc.active ? '\u25CF' : acc.cooldown ? '\u23F3' : '\u25CB';
			const status = acc.active ? 'active' : acc.cooldown ? 'cooldown' : 'standby';
			const planText = acc.plan ? ` \u2022 ${acc.plan}` : '';
			lines.push(`${acc.error ? '⚠' : icon} ${acc.name ?? acc.id} [${status}${planText}]`);
			if (acc.error) lines.push(`  ${acc.error}`);
			const keys = Object.keys(acc.windows).sort((a, b) => {
				const order = detailWindowOrder(a) - detailWindowOrder(b);
				return order !== 0 ? order : a.localeCompare(b);
			});
			for (const key of keys) {
				const percent = acc.windows[key];
				if (typeof percent !== 'number') continue;
				lines.push(renderWindowLine(key, percent, acc.resets));
			}
		}
		if (typeof options.fetchedAt === 'number' && Number.isFinite(options.fetchedAt) && options.fetchedAt > 0) {
			lines.push('');
			lines.push(`Updated ${fetchAgeLabel(options.fetchedAt, now)}`);
		}
		return lines.join('\n');
	}

	const headerPlan = normalized.plan ? ` (${normalized.plan})` : '';
	const headerModel = options.modelId ? ` \u2022 ${options.modelId}` : '';
	const lines: string[] = [`Subscription usage \u2014 ${providerId}${headerPlan}${headerModel}`];
	const keys = Object.keys(normalized.windows).sort((a, b) => {
		const order = detailWindowOrder(a) - detailWindowOrder(b);
		return order !== 0 ? order : a.localeCompare(b);
	});
	for (const key of keys) {
		const percent = normalized.windows[key];
		if (typeof percent !== 'number') continue;
		lines.push(renderWindowLine(key, percent, normalized.resets));
	}
	if (typeof normalized.resetsLeft === 'number') {
		const label = normalized.resetsLeft === 1 ? '1 left' : `${normalized.resetsLeft} left`;
		lines.push(`  \u2022 resets:   ${label}`);
	}
	if (normalized.balance) {
		lines.push(`  \u2022 balance:  ${formatBalance(normalized.balance)}`);
	}
	if (usesDeepSeekPeakPricing(providerId, options.modelId)) {
		const peak = getDeepSeekPeakInfo(now);
		const tag = peak.isPeak ? `Peak hours ${resetLabel(peak.nextFlipMs, now)} left` : deepSeekOffPeakDetail(peak, now);
		lines.push(`  \u2022 deepseek: ${tag}`);
		lines.push(`  \u2022 peak win: ${formatDeepSeekPeakWindows(now)}`);
	}
	if (typeof options.fetchedAt === 'number' && Number.isFinite(options.fetchedAt) && options.fetchedAt > 0) {
		lines.push(`Updated ${fetchAgeLabel(options.fetchedAt, now)}`);
	}
	return lines.join('\n');
}
