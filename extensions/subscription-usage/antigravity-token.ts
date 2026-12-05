import { fetch as undiciFetch } from "undici";
import { CLIENT_ID, CLIENT_SECRET, TOKEN_URL } from "../antigravity/auth/oauth.ts";
import { ENDPOINT_FALLBACKS } from "../antigravity/client/client.ts";
import { PROVIDER_ID as ANTIGRAVITY_POOL_ID } from '../antigravity/models/models.ts';
import { ipv4Dispatcher } from "./core.ts";
import { anySignal, usageHttpError } from "./providers-core.ts";

export const RETRYABLE_ANTIGRAVITY_STATUSES = new Set([
	403,
	404,
	429,
	500,
	502,
	503,
	504,
]);

/** Match Antigravity's endpoint order so quota reads use the same pool. */
export function antigravityEndpointCandidates(
	env: NodeJS.ProcessEnv = process.env,
): string[] {
	const explicit = env.ANTIGRAVITY_BASE_URL?.trim();
	return explicit ? [explicit] : [...ENDPOINT_FALLBACKS];
}

export interface CachedAntigravityToken {
	token: string;
	expiresAt: number;
	refreshToken: string;
}
let cachedAntigravityToken: CachedAntigravityToken | undefined;

export function resetCachedAntigravityToken(): void {
	cachedAntigravityToken = undefined;
}
export const cachedAntigravityTiers = new Map<string, { plan: string; cachedAt: number }>();
export const TIER_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

export async function refreshAntigravityToken(
	refreshToken: string,
	signal?: AbortSignal,
): Promise<string> {
	if (
		cachedAntigravityToken &&
		cachedAntigravityToken.refreshToken === refreshToken &&
		Date.now() < cachedAntigravityToken.expiresAt
	) {
		return cachedAntigravityToken.token;
	}
	const res = await undiciFetch(TOKEN_URL, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			client_id: CLIENT_ID,
			client_secret: CLIENT_SECRET,
			refresh_token: refreshToken,
			grant_type: "refresh_token",
		}).toString(),
		dispatcher: ipv4Dispatcher,
		signal: anySignal(signal, AbortSignal.timeout(10_000)),
	});
	if (!res.ok) {
		const error = await usageHttpError(res as unknown as Response, ANTIGRAVITY_POOL_ID, [refreshToken]);
		throw new Error(`token refresh ${error.message}`);
	}
	const data = (await res.json()) as { access_token?: unknown; expires_in?: unknown };
	if (typeof data.access_token !== "string" || !data.access_token) {
		throw new Error("token refresh response did not include an access token");
	}
	const expiresInSec = typeof data.expires_in === "number" ? data.expires_in : 3600;
	cachedAntigravityToken = {
		token: data.access_token,
		expiresAt: Date.now() + Math.max(60_000, (expiresInSec - 60) * 1000),
		refreshToken,
	};
	return data.access_token;
}

/** Antigravity (Google Cloud Code Assist): 5h & weekly pools for Gemini and Claude/GPT models. */
