export interface DockTheme {
	fg(color: string, text: string): string;
}

export type DockState = 'on' | 'off' | 'busy' | 'error';

const DOT: Record<DockState, [string, string]> = {
	on: ['success', '●'],
	off: ['dim', '○'],
	busy: ['warning', '●'],
	error: ['error', '●'],
};

export const DOCK_ICON = {
	/** nf-md-shield_check — a private-use codepoint, unreadable without its name. */
	invar: '\u{f0565}',
	/** nf-md-target — a private-use codepoint, unreadable without its name. */
	goal: '\u{f04fe}',
	advisor: '◆',
} as const;

export function dockBadge(theme: DockTheme, icon: string, label: string, state: DockState = 'on'): string {
	const [color, dot] = DOT[state];
	return `${theme.fg(color, dot)} ${theme.fg('accent', icon)} ${theme.fg('muted', `${label}:`)}`;
}
