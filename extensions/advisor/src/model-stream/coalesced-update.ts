export const ADVISOR_STREAM_UPDATE_INTERVAL_MS = 90;

const defaultScheduler: CoalescedUpdateScheduler = {
  clearTimeout,
  now: Date.now,
  setTimeout: (callback, delay) => setTimeout(callback, delay),
};

interface CoalescedUpdateResult {
  error?: unknown;
  failed: boolean;
}

export interface CoalescedUpdate<T> {
  cancel: () => void;
  flush: () => CoalescedUpdateResult;
  update: (value: T) => void;
}

export interface CoalescedUpdateScheduler {
  clearTimeout: (timer: ReturnType<typeof setTimeout>) => void;
  now: () => number;
  setTimeout: (
    callback: () => void,
    delay: number
  ) => ReturnType<typeof setTimeout>;
}

/** Publishes at most one stream update per interval; the first in a burst is immediate and flush() closes for terminal paths. */
export const createCoalescedUpdate = <T>(
  publish: (value: T) => void,
  intervalMs = ADVISOR_STREAM_UPDATE_INTERVAL_MS,
  scheduler: CoalescedUpdateScheduler | undefined = defaultScheduler
): CoalescedUpdate<T> => {
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new Error("Coalesced update interval must be positive and finite.");
  }

  let closed = false;
  let pending: { value: T } | undefined;
  let lastPublishedAt: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let publishError: unknown;
  let publishFailed = false;

  const clearTimer = () => {
    if (timer !== undefined) {
      scheduler.clearTimeout(timer);
      timer = undefined;
    }
  };

  const publishPending = () => {
    timer = undefined;

    if (!pending) {
      return;
    }

    const { value } = pending;
    pending = undefined;
    lastPublishedAt = scheduler.now();

    try {
      publish(value);
    } catch (error) {
      publishFailed = true;
      publishError = error;
      closed = true;
      clearTimer();
    }
  };

  const schedule = () => {
    const elapsed =
      lastPublishedAt === undefined
        ? intervalMs
        : scheduler.now() - lastPublishedAt;

    const delay = Math.max(0, intervalMs - elapsed);

    if (delay === 0) {
      // A zero delay publishes synchronously rather than through the timer,
      // so the first update of a burst lands before the caller continues.
      publishPending();

      return;
    }

    timer = scheduler.setTimeout(publishPending, delay);
    timer.unref?.();
  };

  return {
    cancel: () => {
      closed = true;
      clearTimer();
      pending = undefined;
    },
    flush: () => {
      if (!closed) {
        closed = true;
        clearTimer();
        publishPending();
      }

      return { error: publishError, failed: publishFailed };
    },
    update: (value) => {
      if (closed) {
        return;
      }

      if (publishFailed) {
        throw publishError;
      }

      pending = { value };

      if (timer === undefined) {
        schedule();
      }

      if (publishFailed) {
        throw publishError;
      }
    },
  };
};
