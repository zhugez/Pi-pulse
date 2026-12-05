// Adapted from gemini-web-to-api (https://github.com/ntthanh2603/gemini-web-to-api)
// Pinned upstream commit: 1f1577dbd479d5b61a1c5f03de742ffcdeb51f6d
// Copyright (c) 2025 Nguyễn Tuấn Thành
// Licensed under the MIT License.

import { GeminiWebError } from '../protocol.js';

export class AsyncMutex {
  private locked = false;
  private queue: Array<{
    resolve: () => void;
    reject: (err: unknown) => void;
  }> = [];

  async acquire(signal?: AbortSignal, closeSignal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    closeSignal?.throwIfAborted();
    if (!this.locked) {
      this.locked = true;
      return;
    }
    return new Promise<void>((resolve, reject) => {
      let entry: { resolve: () => void; reject: (err: unknown) => void };

      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort);
        closeSignal?.removeEventListener('abort', onClose);
      };

      const removeSelf = () => {
        const idx = this.queue.indexOf(entry);
        if (idx !== -1) {
          this.queue.splice(idx, 1);
        }
      };

      const onAbort = () => {
        cleanup();
        removeSelf();
        reject(signal?.reason ?? new GeminiWebError('network'));
      };

      const onClose = () => {
        cleanup();
        removeSelf();
        reject(new GeminiWebError('closed'));
      };

      entry = {
        resolve: () => {
          cleanup();
          resolve();
        },
        reject: (err: unknown) => {
          cleanup();
          reject(err);
        },
      };

      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      if (closeSignal) {
        if (closeSignal.aborted) {
          onClose();
          return;
        }
        closeSignal.addEventListener('abort', onClose, { once: true });
      }

      this.queue.push(entry);
    });
  }

  release(): void {
    if (this.queue.length > 0) {
      const next = this.queue.shift();
      next?.resolve();
    } else {
      this.locked = false;
    }
  }
}
