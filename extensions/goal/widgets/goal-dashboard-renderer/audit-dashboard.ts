import type { AuditResultCard, AuditorDashboardModel } from "../auditor-dashboard-model.ts";
import { type GoalKeybinding, bindingKeys } from "../../goal-controls.ts";
import { type RenderColor, accent, boxFooter, boxHeader, boxLine, boxSectionRule, dim, fit, progressBar } from "./box-chrome.ts";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { formatAuditElapsed } from "../goal-dashboard-model.ts";
import { formatGoalKeybinding } from "../../goal-settings.ts";
import { truncateText } from "../../goal-core.ts";
import { BOX_PADDING, boxTitle, CHARM } from "../../../shared/ui/index.ts";

// ── AUDIT DASHBOARD (§15) ───────────────────────────────────────────────────


const CHECK_SYMBOL = { passed: "", running: "", pending: "", failed: "" } as const;
const CHECK_COLOR = { passed: "success", running: "accent", pending: "muted", failed: "error" } as const;

/**
 * Structured audit dashboard (§15.3): five check stages, a progress bar, and
 * the elapsed duration, using the same visual system as the goal dashboard.
 * Raw tools and recent output appear only when showToolDetails is set
 * (expanded/debug audit mode) or when the audit finished with a failure.
 */
export function renderAuditorDashboard(
	model: AuditorDashboardModel,
	theme: Theme,
	width: number,
	opts: { showToolDetails?: boolean; interruptKey?: GoalKeybinding } = {},
): string[] {
	const inner = width - BOX_PADDING;
	const lines: string[] = [];
	const duration = formatAuditElapsed(model.elapsedMs);
	lines.push(boxHeader(theme, width, boxTitle(CHARM.flower, `Independent completion audit · ${model.auditorLabel}`, theme), dim(theme, duration)));

	for (const check of model.checks) {
		const symbol = CHECK_SYMBOL[check.state];
		const color = CHECK_COLOR[check.state];
		lines.push(boxLine(theme, width, `${theme.fg(color as RenderColor, symbol)} ${check.label}`));
	}

	if (model.percentage !== undefined) {
		const barWidth = Math.max(8, Math.min(inner - 12, 30));
		const bar = progressBar(theme, model.percentage, barWidth);
		lines.push(boxLine(theme, width, `${bar} ${theme.fg("muted", `${model.percentage}%`)}`));
	}

	const showDiagnostics = opts.showToolDetails === true || model.verdict === "disapproved" || model.verdict === "error";
	if (showDiagnostics) {
		if (model.currentTool) {
			const args = model.currentToolArgs ? ` ${dim(theme, truncateText(model.currentToolArgs, Math.max(10, inner - 20)))}` : "";
			lines.push(boxLine(theme, width, `${accent(theme, "tool")} ${model.currentTool}${args}`));
		}
		if (model.recentOutput.length > 0) {
			lines.push(boxSectionRule(theme, width, "Recent output"));
			for (const output of model.recentOutput.slice(0, 3)) {
				lines.push(boxLine(theme, width, dim(theme, truncateText(output, Math.max(8, inner - 4)))));
			}
		}
	}

	lines.push(boxFooter(theme, width, model.active && bindingKeys(opts.interruptKey ?? "escape").length ? `${formatGoalKeybinding(opts.interruptKey ?? "escape")}: stop audit` : ""));
	return lines;
}

/** Audit result card (§15.4): APPROVED or CHANGES REQUIRED / ERROR. */
export function renderAuditResultCard(card: AuditResultCard, theme: Theme, width: number): string[] {
	const inner = width - BOX_PADDING;
	const lines: string[] = [];
	const success = card.verdict === "approved";
	const accentColor = success ? "success" : "error";
	lines.push(boxHeader(theme, width, boxTitle(success ? CHARM.heart : CHARM.flower, `Audit result · ${card.label}`, theme, accentColor)));
	for (const line of card.lines) {
		const symbol = success ? "" : "";
		lines.push(boxLine(theme, width, `${theme.fg(accentColor as RenderColor, symbol)} ${fit(line, inner - 2)}`));
	}
	lines.push(boxFooter(theme, width, ""));
	return lines;
}
