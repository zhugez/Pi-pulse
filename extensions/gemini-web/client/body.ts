// Adapted from gemini-web-to-api (https://github.com/ntthanh2603/gemini-web-to-api)
// Pinned upstream commit: 1f1577dbd479d5b61a1c5f03de742ffcdeb51f6d
// Copyright (c) 2025 Nguyễn Tuấn Thành
// Licensed under the MIT License.

import { GeminiWebError } from '../protocol.js';

export async function readBoundedBody(
  isClosed: () => boolean,
  response: Response,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<string> {
  if (isClosed()) throw new GeminiWebError('closed');
  signal?.throwIfAborted();
  if (!response.body) {
    if (typeof response.text === 'function') {
      const text = await response.text();
      if (Buffer.byteLength(text) > maxBytes) {
        throw new GeminiWebError('protocol');
      }
      return text;
    }
    return '';
  }

  if (typeof response.body.getReader !== 'function') {
    const text = await response.text();
    if (Buffer.byteLength(text) > maxBytes) {
      throw new GeminiWebError('protocol');
    }
    return text;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let totalBytes = 0;
  let result = '';

  const onAbort = () => {
    try {
      void reader.cancel(signal?.reason);
    } catch {
      // ignore
    }
  };

  if (signal) {
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  }

  try {
    while (true) {
      if (isClosed()) throw new GeminiWebError('closed');
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (isClosed()) throw new GeminiWebError('closed');
      signal?.throwIfAborted();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // ignore cancel error
          }
          throw new GeminiWebError('protocol');
        }
        result += decoder.decode(value, { stream: true });
      }
    }
    result += decoder.decode();
    return result;
  } catch (error) {
    try {
      await reader.cancel(signal?.reason);
    } catch {
      // ignore cancel error
    }
    if (isClosed()) throw new GeminiWebError('closed');
    if (signal?.aborted) throw signal.reason ?? error;
    if (error instanceof GeminiWebError) throw error;
    throw new GeminiWebError('network');
  } finally {
    signal?.removeEventListener('abort', onAbort);
    try {
      reader.releaseLock();
    } catch {
      // ignore lock release error
    }
  }
}
