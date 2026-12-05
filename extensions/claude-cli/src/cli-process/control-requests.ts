import type { Writable } from "node:stream";
import type { ThinkingControl } from "../thinking-config.js";

/**
 * How long a thinking change may take to be acknowledged. The CLI answers in
 * milliseconds; past this the process is treated as unable to take it and the
 * provider spawns a fresh one with the right flags instead.
 */
export const THINKING_CONTROL_TIMEOUT_MS = 5_000;

let controlSeq = 0;

/** Our own control requests awaiting the CLI's answer, by request id. */
export class ControlRequests {
  private waiters = new Map<string, (ok: boolean) => void>();

  send(stdin: Writable, request: ThinkingControl): Promise<boolean> {
    const requestId = `pcc-${(++controlSeq).toString(36)}-${Date.now().toString(36)}`;
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(
        () => settle(false),
        THINKING_CONTROL_TIMEOUT_MS,
      );
      timer.unref?.();
      const settle = (ok: boolean) => {
        clearTimeout(timer);
        this.waiters.delete(requestId);
        resolve(ok);
      };
      this.waiters.set(requestId, settle);
      try {
        stdin.write(
          JSON.stringify({
            type: "control_request",
            request_id: requestId,
            request,
          }) + "\n",
        );
      } catch {
        settle(false);
      }
    });
  }

  waiter(requestId: string): ((ok: boolean) => void) | undefined {
    return this.waiters.get(requestId);
  }

  /** Answer every outstanding control request with a failure. */
  failAll(): void {
    for (const settle of [...this.waiters.values()]) settle(false);
  }
}
