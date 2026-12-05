import { existsSync, readFileSync } from "node:fs";

import { isRecord } from "../../content-utils.ts";
import type { RecordValue } from "../../content-utils.ts";
import { CONFIG_SCHEMA, SAVED_CONFIG_KEYS } from "../schema.ts";
import type { PersistedConfigKey } from "../schema.ts";
import type { AdvisorConfig } from "../types.ts";

export type SavedConfigKey = PersistedConfigKey;

export type ConfigState = {
  [Key in SavedConfigKey]: AdvisorConfig[Key];
};

export const currentConfigState = (): ConfigState =>
  // SAFETY: SAVED_CONFIG_KEYS enumerates exactly the ConfigState keys, so fromEntries yields ConfigState.
  Object.fromEntries(
    SAVED_CONFIG_KEYS.map((key) => [key, CONFIG_SCHEMA[key].current()])
  ) as ConfigState;

export const sameConfigValue = <Value>(left: Value, right: Value) =>
  JSON.stringify(left) === JSON.stringify(right);

/** Keys advisor.json may hold that are not AdvisorConfig settings but are
 * still legitimate (hand-placed secrets). They stay out of CONFIG_SCHEMA, are
 * preserved like any unknown key, and never trigger the typo warning. */
export const RESERVED_ADVISOR_JSON_KEYS = new Set(["typesafe_api_key"]);

export const readExistingConfig = (path: string): RecordValue => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));

    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

export const readConfigForSave = (path: string): RecordValue => {
  if (!existsSync(path)) {
    return {};
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(readFileSync(path, "utf-8"));
  } catch (error) {
    throw new Error(
      `Cannot save Advisor configuration at ${path}: existing JSON is malformed; fix advisor.json before saving.`,
      { cause: error }
    );
  }

  if (!isRecord(parsed)) {
    throw new Error(
      `Cannot save Advisor configuration at ${path}: configuration must be a JSON object.`
    );
  }

  return parsed;
};

const shouldPersistConfigKey = (
  key: SavedConfigKey,
  persistAdvisor: boolean,
  persistExecutor: boolean
) =>
  (key !== "advisor" || persistAdvisor) &&
  (key !== "executor" || persistExecutor);

export const applyChangedConfigValues = (
  existing: RecordValue,
  current: ConfigState,
  changedKeys: readonly SavedConfigKey[],
  persistAdvisor: boolean,
  persistExecutor: boolean
): RecordValue => {
  const dropped = new Set<string>();
  const data: RecordValue = { ...existing };

  for (const key of changedKeys) {
    if (!shouldPersistConfigKey(key, persistAdvisor, persistExecutor)) {
      continue;
    }

    const value = current[key];
    const isEmptyModelRef = (key === "advisor" || key === "executor") && !value;

    if (value === undefined || isEmptyModelRef) {
      dropped.add(key);
    } else {
      data[key] = value;
    }
  }

  if (dropped.size === 0) {
    return data;
  }

  const retained: RecordValue = {};

  for (const key of Object.keys(data)) {
    if (!dropped.has(key)) {
      retained[key] = data[key];
    }
  }

  return retained;
};
