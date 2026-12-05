import { PROVIDER_ID as ANTIGRAVITY_POOL_ID } from '../antigravity/models/models.ts';
import { asRecord } from "./data.ts";

export function anySignal(a?: AbortSignal, b?: AbortSignal): AbortSignal {
	if (!a) return b ?? new AbortController().signal;
	if (!b) return a;
	return AbortSignal.any([a, b]);
}

/** Read only public error fields, never dump response bodies or credentials. */
export async function usageHttpError(res: Response, provider: string, secrets: string[]): Promise<Error> {
	let detail = "";
	try {
		const json = asRecord(await res.json());
		const error = asRecord(json?.error);
		detail = [...new Set([
			error?.status, error?.code, error?.message,
			typeof json?.error === "string" ? json.error : undefined,
			json?.error_description, json?.message,
		].filter((value): value is string => typeof value === "string"))].join(": ");
		for (const secret of secrets) {
			if (secret) detail = detail.replaceAll(secret, "[REDACTED]");
		}
		// API text is untrusted terminal output; strip control characters.
		detail = detail.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 400);
	} catch {
		// HTML gateways, empty bodies, and unreadable responses still have a status.
	}
	const hint = res.status === 401 || res.status === 403 || /invalid_grant/.test(detail)
		? provider === "openai-codex" || provider === ANTIGRAVITY_POOL_ID
			? `; use /login for ${provider} or replace the environment token${res.status === 403 ? "; check account permissions/license if it persists" : ""}`
			: "; check API key credentials and account permissions"
		: "";
	return new Error(`HTTP ${res.status}${detail ? `: ${detail}` : ""}${hint}`);
}
