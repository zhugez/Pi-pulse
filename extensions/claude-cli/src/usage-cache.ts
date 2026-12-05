import fs from "node:fs";
import path from "node:path";
import os from "node:os";

export function syncRateLimitToUsageCache(info: Record<string, unknown>): void {
  // Sync rate limit to subscription-usage-cache.json for /usage command
  try {
    // The event often omits utilization; writing 0% would mask real usage.
    if (typeof info.utilization !== "number") return;
    const rawType = String(info.rateLimitType || "5h");
    const windowKey =
      ({ five_hour: "5h", seven_day: "7d", seven_day_opus: "opus", seven_day_sonnet: "sonnet" } as Record<string, string>)[rawType] ?? rawType;
    const pct = Math.round(info.utilization * 100);
    const resetSec = typeof info.resetsAt === "number" ? info.resetsAt : undefined;
    const resetMs = resetSec ? (resetSec < 10_000_000_000 ? resetSec * 1000 : resetSec) : undefined;

    let plan: string | undefined;
    try {
      const credPath = path.join(os.homedir(), ".claude", ".credentials.json");
      const creds = JSON.parse(fs.readFileSync(credPath, "utf8"));
      if (creds?.claudeAiOauth?.subscriptionType) {
        plan = String(creds.claudeAiOauth.subscriptionType);
      }
    } catch {}

    const cachePath = path.join(os.homedir(), ".pi", "agent", "subscription-usage-cache.json");
    let existing: Record<string, any> = {};
    try {
      existing = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    } catch {}

    const currentData = existing["claude-cli"]?.data ?? { windows: {}, resets: {} };
    currentData.windows = { ...currentData.windows, [windowKey]: pct };
    if (resetMs) {
      currentData.resets = { ...currentData.resets, [windowKey]: resetMs };
    }
    if (plan) {
      currentData.plan = plan;
    }
    existing["claude-cli"] = {
      data: currentData,
      fetchedAt: Date.now(),
    };

    fs.writeFileSync(cachePath, JSON.stringify(existing, null, 2), "utf8");
  } catch {}
}
