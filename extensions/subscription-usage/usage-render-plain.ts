import { normalizePercent } from "./data.ts";
import { resetLabel, vnStamp } from "./labels.ts";
import { detailBar, detailWindowOrder, fetchAgeLabel, formatBalance } from "./bars.ts";
import { deepSeekOffPeakDetail, formatDeepSeekPeakWindows, getDeepSeekPeakInfo, usesDeepSeekPeakPricing } from "./timing.ts";
import type { UsageRenderContext } from "./usage-render.ts";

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
