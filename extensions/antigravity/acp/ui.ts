import { homedir } from "node:os";
import { basename } from "node:path";
import type { ExtensionContext, Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import {
  sliceByColumn,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type Component,
  type KeybindingsManager,
  type TUI,
} from "@earendil-works/pi-tui";
import { redactSecrets } from "../utils/security.ts";
import { cleanText } from "../utils/text.ts";
import { isRecord } from "../utils/util.ts";
import type {
  AcpPermissionOption,
  AcpRequestPermissionParams,
  AcpRequestPermissionResult,
  AcpToolLocation,
} from "./protocol.ts";

const WIDGET_KEY = "antigravity-acp";
const STATUS_KEY = "antigravity";
const THINKING_MESSAGE = "Antigravity ACP thinking…";
const MAX_VISIBLE_TOOLS = 6;
const MAX_VISIBLE_PLAN = 4;
const MAX_WORKING_TITLE = 40;
/** Row width for hosts that take plain widget lines and never report a terminal width. */
const PLAIN_PANEL_WIDTH = 78;
/** Share of an ellipsized path kept from its start; the rest keeps the file name visible. */
const PATH_HEAD_SHARE = 1 / 3;

type PanelTheme = Pick<Theme, "fg" | "bold">;
const PLAIN_THEME: PanelTheme = { fg: (_color, text) => text, bold: (text) => text };

type TrackedTool = {
  id: string;
  title: string;
  kind?: string;
  status: string;
  location?: string;
};

type TrackedPlanEntry = {
  content: string;
  status: string;
};

type PanelSection = {
  title: string;
  stats: string;
  charm: string;
  rows: string[];
};

function statusIcon(status: string, theme: PanelTheme): [icon: string, color: ThemeColor] {
  switch (status.toLowerCase()) {
    case "completed":
    case "done":
      return ["✓", "success"];
    case "failed":
    case "error":
    case "cancelled":
      return ["✗", "error"];
    case "in_progress":
    case "running":
      return [theme === PLAIN_THEME ? "●" : "✿", "accent"];
    default:
      return ["○", "dim"];
  }
}

function isActive(tool: TrackedTool): boolean {
  return ["in_progress", "running", "pending"].includes(tool.status);
}

function formatLocation(
  locations: AcpToolLocation[] | undefined,
  cwd: string | undefined,
): string | undefined {
  const first = locations?.[0];
  let path = cleanText(first?.path, 1000);
  if (!path) return undefined;
  const home = homedir();
  if (cwd && path.startsWith(`${cwd}/`)) path = path.slice(cwd.length + 1);
  else if (path.startsWith(`${home}/`)) path = `~${path.slice(home.length)}`;
  return first?.line !== undefined ? `${path}:${first.line}` : path;
}

/**
 * Fit plain text into `width` columns, keeping `headShare` of it from the start.
 * Unlike `truncateToWidth`, adds no ANSI resets, so callers can color the result or send it over RPC.
 */
function ellipsize(text: string, width: number, headShare = 1): string {
  const textWidth = visibleWidth(text);
  if (textWidth <= width) return text;
  if (width < 1) return "";
  const head = Math.floor((width - 1) * headShare);
  const tail = width - 1 - head;
  return `${sliceByColumn(text, 0, head, true)}…${tail > 0 ? sliceByColumn(text, textWidth - tail, tail, true) : ""}`;
}

/** Wrap plain text to at most `maxLines`, saying how many lines are hidden. */
function wrapLimited(text: string, width: number, maxLines: number): string[] {
  const lines = wrapTextWithAnsi(text, Math.max(1, width));
  if (lines.length <= maxLines) return lines;
  const note = `… +${lines.length - maxLines} lines`;
  const last = sliceByColumn(lines[maxLines - 1] ?? "", 0, Math.max(0, width - note.length), true);
  return [...lines.slice(0, maxLines - 1), last.trimEnd() + note];
}

function renderToolRow(tool: TrackedTool, width: number, theme: PanelTheme): string {
  const [icon, color] = statusIcon(tool.status, theme);
  const prefix = `${theme.fg(color, icon)} `;
  const available = width - 2;
  const location = tool.location;
  // agy titles file tools "File <path>"; repeating the path would only crowd the row.
  if (!location || tool.title.includes(basename(location).replace(/:\d+$/, ""))) {
    return prefix + ellipsize(tool.title, available, location ? PATH_HEAD_SHARE : 1);
  }
  const titleWidth = Math.max(available - visibleWidth(location) - 2, Math.floor(available * 0.6));
  const title = ellipsize(tool.title, titleWidth);
  const shownLocation = ellipsize(location, available - visibleWidth(title) - 2, PATH_HEAD_SHARE);
  return `${prefix}${title}  ${theme.fg("dim", shownLocation)}`;
}

function panelSections(
  plan: readonly TrackedPlanEntry[],
  tools: readonly TrackedTool[],
  width: number,
  theme: PanelTheme,
): PanelSection[] {
  const sections: PanelSection[] = [];

  if (plan.length > 0) {
    const done = plan.filter((entry) => statusIcon(entry.status, theme)[0] === "✓").length;
    sections.push({
      title: "Antigravity ACP plan",
      stats: `${done}/${plan.length} done`,
      charm: "♡",
      rows: plan.slice(0, MAX_VISIBLE_PLAN).map((entry) => {
        const [icon, color] = statusIcon(entry.status, theme);
        return `${theme.fg(color, icon)} ${ellipsize(entry.content, width - 2)}`;
      }),
    });
  }

  if (tools.length > 0) {
    const active = tools.filter(isActive).length;
    const count = `${tools.length} tool${tools.length === 1 ? "" : "s"}`;
    sections.push({
      title: "Antigravity ACP",
      stats: active > 0 ? `${count} · ${active} running` : count,
      charm: "✧",
      rows: tools.slice(-MAX_VISIBLE_TOOLS).map((tool) => renderToolRow(tool, width, theme)),
    });
  }
  return sections;
}

function renderPlainPanel(
  plan: readonly TrackedPlanEntry[],
  tools: readonly TrackedTool[],
): string[] {
  return panelSections(plan, tools, PLAIN_PANEL_WIDTH - 2, PLAIN_THEME).flatMap((section) => [
    `${section.title} · ${section.stats}`,
    ...section.rows.map((row) => `  ${row}`),
  ]);
}

/** Columns a box takes from each content row: a border and a space on both sides. */
const BOX_PADDING = 4;

function boxTitle(charm: string, title: string, theme: PanelTheme): string {
  return `${theme.fg("borderAccent", charm)} ${theme.fg("accent", theme.bold(title))}`;
}

/** Horizontal box border with a label set into it, e.g. `╭─ label ────╮`. */
function boxEdge(
  [left, right]: readonly [string, string],
  label: string,
  width: number,
  theme: PanelTheme,
  color: ThemeColor,
): string {
  const shown = truncateToWidth(label, width - 6, "…");
  const fill = "─".repeat(Math.max(0, width - 5 - visibleWidth(shown)));
  const line = `${theme.fg(color, `${left}─`)} ${shown} ${theme.fg(color, fill + right)}`;
  return truncateToWidth(line, width, "");
}

function boxRow(row: string, width: number, theme: PanelTheme, color: ThemeColor): string {
  const side = theme.fg(color, "│");
  const content = truncateToWidth(row, width - BOX_PADDING, "…", true);
  return truncateToWidth(`${side} ${content} ${side}`, width, "");
}

function renderBoxedPanel(
  plan: readonly TrackedPlanEntry[],
  tools: readonly TrackedTool[],
  width: number,
  theme: PanelTheme,
): string[] {
  const color = "borderMuted";
  const lines = panelSections(plan, tools, width - BOX_PADDING, theme).flatMap((section, index) => {
    const label =
      boxTitle(section.charm, section.title, theme) + theme.fg("dim", ` · ${section.stats}`);
    return [
      boxEdge(index === 0 ? ["╭", "╮"] : ["├", "┤"], label, width, theme, color),
      ...section.rows.map((row) => boxRow(row, width, theme, color)),
    ];
  });
  return [...lines, boxEdge(["╰", "╯"], theme.fg("borderAccent", "✿"), width, theme, color)];
}

type PermissionPrompt = {
  title: string;
  location?: string;
  input?: string;
  options: string[];
};

class PermissionDialog implements Component {
  private selected = 0;

  constructor(
    private readonly prompt: PermissionPrompt,
    private readonly tui: Pick<TUI, "requestRender">,
    private readonly theme: PanelTheme,
    private readonly keybindings: Pick<KeybindingsManager, "matches" | "getKeys">,
    private readonly done: (index: number | undefined) => void,
  ) {}

  invalidate(): void {}

  render(width: number): string[] {
    const { theme, prompt } = this;
    const inner = width - BOX_PADDING;
    const color = "borderAccent";
    const key = (id: Parameters<KeybindingsManager["getKeys"]>[0]) =>
      this.keybindings.getKeys(id)[0] ?? "unbound";
    const body = wrapLimited(prompt.title, inner, 2);
    if (prompt.location) {
      body.push(theme.fg("muted", ellipsize(prompt.location, inner, PATH_HEAD_SHARE)));
    }
    if (prompt.input) {
      body.push(...wrapLimited(prompt.input, inner, 2).map((line) => theme.fg("muted", line)));
    }
    body.push("");
    prompt.options.forEach((option, index) => {
      const label = ellipsize(option, inner - 2);
      body.push(index === this.selected ? theme.fg("accent", `→ ${label}`) : `  ${label}`);
    });
    const hint = `${key("tui.select.up")}/${key("tui.select.down")} move · ${key("tui.select.confirm")} select · ${key("tui.select.cancel")} cancel`;
    return [
      boxEdge(["╭", "╮"], boxTitle("♡", "Antigravity ACP permission", theme), width, theme, color),
      ...body.map((row) => boxRow(row, width, theme, color)),
      boxEdge(["╰", "╯"], theme.fg("dim", hint), width, theme, color),
    ];
  }

  handleInput(data: string): void {
    const count = this.prompt.options.length;
    if (this.keybindings.matches(data, "tui.select.up")) {
      this.selected = (this.selected - 1 + count) % count;
    } else if (this.keybindings.matches(data, "tui.select.down")) {
      this.selected = (this.selected + 1) % count;
    } else if (this.keybindings.matches(data, "tui.select.confirm")) {
      this.done(this.selected);
      return;
    } else if (this.keybindings.matches(data, "tui.select.cancel")) {
      this.done(undefined);
      return;
    } else {
      return;
    }
    this.tui.requestRender();
  }
}

function summarizeInput(rawInput: unknown): string | undefined {
  if (typeof rawInput === "string" && rawInput.trim()) {
    return cleanText(redactSecrets(rawInput.trim()), 4000);
  }
  if (!isRecord(rawInput)) return undefined;
  for (const key of ["command", "CommandLine", "path", "Path", "url", "query", "pattern"]) {
    const val = rawInput[key];
    if (typeof val === "string" && val.trim()) {
      return cleanText(redactSecrets(val.trim()), 4000);
    }
  }
  return undefined;
}

function pickAutoApproveOption(
  options: readonly AcpPermissionOption[],
): AcpPermissionOption | undefined {
  return (
    options.find((o) => o.kind === "allow_once") ??
    options.find((o) => o.kind === "allow_always") ??
    options.find((o) => /\ballow\b|\bapprove\b|\byes\b/i.test(o.name))
  );
}

/**
 * Bridges ACP live updates and permission prompts onto Pi's `ExtensionContext.ui`.
 */
export class AcpUiBridge {
  private ctx?: ExtensionContext;
  private readonly tools = new Map<string, TrackedTool>();
  private planEntries: TrackedPlanEntry[] = [];

  setContext(ctx: ExtensionContext | undefined): void {
    this.ctx = ctx;
  }

  get context(): ExtensionContext | undefined {
    return this.ctx;
  }

  setStatus(label: string | undefined): void {
    if (!this.ctx?.hasUI) return;
    try {
      this.ctx.ui.setStatus(STATUS_KEY, label);
    } catch {
      // UI may be detached during shutdown.
    }
  }

  beginTurn(): void {
    this.tools.clear();
    this.planEntries = [];
    this.setWorkingMessage(THINKING_MESSAGE);
  }

  onToolCall(params: {
    toolCallId: string;
    title?: string;
    kind?: string;
    status?: string;
    locations?: AcpToolLocation[];
  }): void {
    const existing = this.tools.get(params.toolCallId);
    const rawTitle = params.title || existing?.title || params.kind || "tool";
    const title = cleanText(redactSecrets(rawTitle), 300) ?? "tool";
    const status = params.status || existing?.status || "in_progress";
    const location = formatLocation(params.locations, this.ctx?.cwd) ?? existing?.location;
    this.tools.set(params.toolCallId, {
      id: params.toolCallId,
      title,
      kind: params.kind ?? existing?.kind,
      status,
      location,
    });
    this.renderWidget();
  }

  removeToolCall(toolCallId: string): void {
    if (!this.tools.delete(toolCallId)) return;
    this.renderWidget();
    if (this.tools.size === 0) this.setWorkingMessage(THINKING_MESSAGE);
  }

  onPlan(entries: Array<{ content: string; status?: string }> | undefined): void {
    if (!entries) return;
    this.planEntries = entries.map((entry) => ({
      content: cleanText(redactSecrets(entry.content), 300) ?? "",
      status: entry.status || "pending",
    }));
    this.renderWidget();
  }

  clearTurn(): void {
    this.tools.clear();
    this.planEntries = [];
    if (!this.ctx?.hasUI) return;
    try {
      this.ctx.ui.setWidget(WIDGET_KEY, undefined);
      this.ctx.ui.setWorkingMessage();
    } catch {
      // ignore
    }
  }

  async requestPermission(
    params: AcpRequestPermissionParams,
    options: { autoApprove: boolean; signal?: AbortSignal },
  ): Promise<AcpRequestPermissionResult> {
    const choices = params.options ?? [];
    if (choices.length === 0) {
      return { outcome: { outcome: "cancelled" } };
    }

    if (options.autoApprove) {
      const picked = pickAutoApproveOption(choices);
      return picked
        ? { outcome: { outcome: "selected", optionId: picked.optionId } }
        : { outcome: { outcome: "cancelled" } };
    }

    if (!this.ctx?.hasUI) {
      return { outcome: { outcome: "cancelled" } };
    }

    const rawToolTitle =
      params.toolCall?.title ||
      params.toolCall?.name ||
      params.toolCall?.kind ||
      "Antigravity action";
    let title = cleanText(redactSecrets(rawToolTitle), 300) ?? "Antigravity action";
    const location = formatLocation(params.toolCall?.locations, this.ctx.cwd);
    let input = summarizeInput(params.toolCall?.rawInput ?? params.toolCall?.args);
    // agy often titles a tool with its own, possibly shortened, command: show the full one once.
    if (input?.startsWith(title.replace(/(?:…|\.\.\.)$/, ""))) {
      title = input;
      input = undefined;
    }

    const labels = choices.map((choice) => choice.name || choice.optionId);
    try {
      let match: AcpPermissionOption | undefined;
      if (this.ctx.mode === "tui") {
        const optionLabels = labels.map((label) => cleanText(label, 200) ?? "?");
        const index = await this.showPermissionDialog(
          { title, location, input, options: optionLabels },
          options.signal,
        );
        match = index === undefined ? undefined : choices[index];
      } else {
        const header = [
          `Antigravity ACP permission: ${ellipsize(title, 120)}`,
          location && ellipsize(location, 80, PATH_HEAD_SHARE),
          input && ellipsize(input, 120),
        ];
        const selected = await this.ctx.ui.select(header.filter(Boolean).join("\n"), labels, {
          signal: options.signal,
        });
        match = choices[labels.indexOf(selected ?? "")] ?? choices.find((c) => c.optionId === selected);
      }
      return match
        ? { outcome: { outcome: "selected", optionId: match.optionId } }
        : { outcome: { outcome: "cancelled" } };
    } catch {
      return { outcome: { outcome: "cancelled" } };
    }
  }

  private async showPermissionDialog(
    prompt: PermissionPrompt,
    signal: AbortSignal | undefined,
  ): Promise<number | undefined> {
    if (!this.ctx || signal?.aborted) return undefined;
    let abort: (() => void) | undefined;
    try {
      return await this.ctx.ui.custom<number | undefined>(
        (tui, theme, keybindings, done) => {
          abort = () => done(undefined);
          signal?.addEventListener("abort", abort, { once: true });
          return new PermissionDialog(prompt, tui, theme, keybindings, done);
        },
        { blocked: { kind: "permission", message: "Antigravity ACP permission" } },
      );
    } finally {
      if (abort) signal?.removeEventListener("abort", abort);
    }
  }

  private setWorkingMessage(message: string): void {
    if (!this.ctx?.hasUI) return;
    try {
      this.ctx.ui.setWorkingMessage(this.ctx.mode === "tui" ? `✿ ${message}` : message);
    } catch {
      // UI may be detached during shutdown.
    }
  }

  private renderWidget(): void {
    if (!this.ctx?.hasUI) return;
    const plan = this.planEntries;
    const tools = [...this.tools.values()];

    if (tools.length > 0) {
      const active = tools.slice(-MAX_VISIBLE_TOOLS).find(isActive);
      this.setWorkingMessage(
        active
          ? `Antigravity ACP: ${ellipsize(active.title, MAX_WORKING_TITLE)}`
          : "Antigravity ACP working…",
      );
    }

    const placement = { placement: "aboveEditor" } as const;
    try {
      if (plan.length === 0 && tools.length === 0) {
        this.ctx.ui.setWidget(WIDGET_KEY, undefined, placement);
      } else if (this.ctx.mode === "tui") {
        this.ctx.ui.setWidget(
          WIDGET_KEY,
          (_tui, theme) => ({
            render: (width) => renderBoxedPanel(plan, tools, width, theme),
            invalidate() {},
          }),
          placement,
        );
      } else {
        // RPC hosts drop component factories, so they get plain lines.
        this.ctx.ui.setWidget(WIDGET_KEY, renderPlainPanel(plan, tools), placement);
      }
    } catch {
      // ignore
    }
  }
}
