import { Key, matchesKey } from "@earendil-works/pi-tui";

import type { JevCredentials } from "../../jev/transport.ts";
import type { JevProviderSelection, JevSetupDeps } from "../types.ts";

type OptionalSetupDep =
  | "modelRegistry"
  | "resolveClassifierKey"
  | "persistClassifierKey"
  | "restoreClassifierKey";

/** Setup dependencies after defaults are applied; only the optional seams may stay unset. */
export type ResolvedJevSetupDeps = Required<
  Omit<JevSetupDeps, OptionalSetupDep>
> &
  Pick<JevSetupDeps, OptionalSetupDep>;

/** Menu navigation: the next selected index, "activate" for Enter, or undefined for other keys. */
export const menuKeyOutcome = (
  keyData: string,
  selectedIndex: number,
  actionCount: number
): number | "activate" | undefined => {
  if (
    matchesKey(keyData, Key.down) ||
    keyData === "\u001B[B" ||
    keyData === "\u001BOB"
  ) {
    return (selectedIndex + 1) % actionCount;
  }

  if (
    matchesKey(keyData, Key.up) ||
    keyData === "\u001B[A" ||
    keyData === "\u001BOA"
  ) {
    return (selectedIndex - 1 + actionCount) % actionCount;
  }

  if (matchesKey(keyData, Key.enter) || keyData === "\r") {
    return "activate";
  }

  return undefined;
};

/** The persisted provider selection for verified credentials. */
export const jevProviderSelection = (
  credentials: JevCredentials,
  baseUrl: string | undefined,
  providerId: string | undefined
): JevProviderSelection => {
  if (credentials.transport !== "typesafe-compatible") {
    return { transport: credentials.transport };
  }

  const selection: JevProviderSelection = {
    transport: credentials.transport,
  };

  if (baseUrl) {
    selection.baseUrl = baseUrl;
  }

  if (providerId) {
    selection.keyProvider = providerId;
  }

  return selection;
};
