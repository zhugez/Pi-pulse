import { execFile } from "node:child_process";
import { basename } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Shown by Windows for toasts from PowerShell; an unregistered app id shows nothing.
const POWERSHELL_APP_ID = "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";

// Drop characters that end an OSC field or a PowerShell single-quoted string.
const clean = (text: string) =>
	[...text].filter(char => char >= " " && char !== "\u007f" && !";'\\".includes(char)).join("");

export type Notification = { command: string; args: string[] } | { sequence: string };

export function notification(title: string, body: string, env = process.env, platform = process.platform): Notification {
	const t = clean(title);
	const b = clean(body);
	if (platform === "win32" || env.WT_SESSION) {
		const type = "Windows.UI.Notifications";
		const script = [
			`[${type}.ToastNotificationManager, ${type}, ContentType = WindowsRuntime] > $null`,
			`$xml = [${type}.ToastNotificationManager]::GetTemplateContent([${type}.ToastTemplateType]::ToastText02)`,
			`$text = $xml.GetElementsByTagName('text')`,
			// Item(n), not [n]: indexing a live XmlNodeList re-enumerates it and fails after the first append.
			`$text.Item(0).AppendChild($xml.CreateTextNode('${t}')) > $null`,
			`$text.Item(1).AppendChild($xml.CreateTextNode('${b}')) > $null`,
			`[${type}.ToastNotificationManager]::CreateToastNotifier('${POWERSHELL_APP_ID}').Show([${type}.ToastNotification]::new($xml))`,
		].join("; ");
		return { command: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-Command", script] };
	}
	if (env.KITTY_WINDOW_ID) return { sequence: `\x1b]99;i=1:d=0;${t}\x1b\\\x1b]99;i=1:p=body;${b}\x1b\\` };
	// OSC 777: Ghostty, iTerm2, WezTerm, rxvt-unicode. Other terminals ignore it.
	return { sequence: `\x1b]777;notify;${t};${b}\x07` };
}

export default function (pi: ExtensionAPI) {
	// agent_settled fires once Pi will not continue on its own (no retry, compaction or queued prompt).
	pi.on("agent_settled", (event, ctx) => {
		// Escape means the user is at the terminal. RPC and print modes own stdout.
		if (event.aborted || ctx.mode !== "tui" || process.env.PI_NOTIFY === "0") return;
		const note = notification("Pi", `${basename(ctx.cwd)}: ready for input`);
		if ("sequence" in note) process.stdout.write(note.sequence);
		else execFile(note.command, note.args, { timeout: 15_000, windowsHide: true }, () => {});
	});
}
