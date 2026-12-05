import { COOLDOWN_MS } from './constants.ts';

export function quotaError(message: string): boolean {
  return /\b(?:usage_limit_reached|usage_not_included|rate_limit_exceeded|server_is_overloaded|slow_down)\b/i.test(message);
}

export function cooldownUntil(headers: Headers, resetAt?: number, now = Date.now()): number {
  const deadlines: number[] = [];
  const millis = Number(headers.get('retry-after-ms'));
  if (headers.has('retry-after-ms') && Number.isFinite(millis) && millis >= 0) deadlines.push(now + millis);
  const retry = headers.get('retry-after');
  if (retry !== null) {
    const seconds = Number(retry);
    const deadline = Number.isFinite(seconds) && seconds >= 0 ? now + seconds * 1000 : Date.parse(retry);
    if (Number.isFinite(deadline)) deadlines.push(deadline);
  }
  if (resetAt !== undefined && Number.isFinite(resetAt)) deadlines.push(resetAt * 1000);
  // Past/zero reset hints still need a small cooldown to avoid hot loops.
  return Math.max(now + 1000, ...(deadlines.length ? deadlines : [now + COOLDOWN_MS]));
}

// Bound error bodies independently of the SDK's header/stream idle timeout.
export async function readErrorBody(response: Response, signal?: AbortSignal): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const guard = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(15_000)]);
  let rejectAbort: (error: unknown) => void = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  const onAbort = () => rejectAbort(new Error('Codex error body cancelled'));
  guard.addEventListener('abort', onAbort, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    guard.throwIfAborted();
    while (size < 16_384) {
      const next = await Promise.race([reader.read(), aborted]);
      if (next.done) break;
      const chunk = next.value.subarray(0, 16_384 - size);
      chunks.push(chunk);
      size += chunk.length;
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    guard.removeEventListener('abort', onAbort);
    void reader.cancel().catch(() => {});
  }
}

// native is injectable only at the SDK boundary: tests exercise registration,
// Models auth resolution and the real Codex HTTP/SSE adapter without credentials.
export type ErrorEnvelope = {
  error?: { code?: unknown; type?: unknown; message?: unknown; resets_at?: unknown };
  type?: unknown;
  code?: unknown;
  message?: unknown;
  resets_at?: unknown;
  response?: { error?: { code?: unknown; type?: unknown; message?: unknown; resets_at?: unknown } };
};

/**
 * The SSE error event and the HTTP error body carry the same fields, only in
 * different envelopes: an event may name itself `type: "error"` and carry a
 * top-level `message`, a body nests everything under `error`.
 */
export function readErrorFields(
  raw: ErrorEnvelope,
  currentCode: string,
  envelope: boolean,
): { code: string; resetAt?: number } {
  const error = raw.error ?? raw.response?.error;
  let code = currentCode;
  const rawCode = error?.code ?? error?.type ?? (envelope && raw.type === 'error' ? raw.code : undefined);
  if (typeof rawCode === 'string') code = rawCode;
  const resetValue = error?.resets_at ?? raw.resets_at;
  const resetAt = typeof resetValue === 'number' ? resetValue : undefined;
  const message = error?.message ?? (envelope && typeof raw.message === 'string' ? raw.message : undefined);
  if (typeof message === 'string' && quotaError(message) && !code) code = message;
  return resetAt === undefined ? { code } : { code, resetAt };
}
