import type { ConsultationTrigger } from "./types.ts";

export interface IssuedAdvice {
  advice: string;
  normalizedQuestion?: string;
  trigger: ConsultationTrigger;
}

export interface AdviceLedger {
  draftConsultations: number;
  issued: Map<string, IssuedAdvice>;
  lastAdvice?: string;
  outcomes: number;
  pending: Set<string>;
  reported: Set<string>;
}

export const freshAdviceLedger = (): AdviceLedger => ({
  draftConsultations: 0,
  issued: new Map(),
  outcomes: 0,
  pending: new Set(),
  reported: new Set(),
});

export const issueAdvice = (
  ledger: AdviceLedger,
  id: string,
  advice: string,
  trigger: ConsultationTrigger,
  draft = false,
  normalizedQuestion?: string
) => {
  const issued: IssuedAdvice = { advice, trigger };

  if (normalizedQuestion) {
    issued.normalizedQuestion = normalizedQuestion;
  }

  ledger.issued.set(id, issued);
  ledger.lastAdvice = advice;

  if (draft) {
    ledger.draftConsultations += 1;
  }
};

/** Returns earlier advice for an exactly-matching normalized question. */
export const reattachedAdviceFor = (
  ledger: AdviceLedger,
  normalizedQuestion: string | undefined
): string | undefined => {
  if (!normalizedQuestion) {
    return undefined;
  }

  for (const entry of ledger.issued.values()) {
    if (entry.normalizedQuestion === normalizedQuestion) {
      return entry.advice;
    }
  }

  return undefined;
};

export const claimTrackedFiles = (ledger: AdviceLedger, paths: string[]) => {
  const advice = ledger.lastAdvice;

  if (!advice || paths.length === 0) {
    return false;
  }

  const mentioned = paths.every((path) => {
    const escaped = path.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");

    const boundary = `(^|[\\s"'\`()\\[])${
      escaped
    }(?=$|[\\s"'\`),;:!?\\]]|\\.(?=\\s|$))`;

    return new RegExp(boundary, "u").test(advice);
  });

  if (!mentioned) {
    return false;
  }

  ledger.lastAdvice = undefined;

  return true;
};

export const reserveAdvice = (ledger: AdviceLedger, id: string) => {
  if (ledger.reported.has(id) || ledger.pending.has(id)) {
    return;
  }

  const advice = ledger.issued.get(id);

  if (!advice) {
    return;
  }

  ledger.pending.add(id);

  return advice;
};

export const commitAdvice = (ledger: AdviceLedger, id: string) => {
  if (!ledger.pending.delete(id)) {
    return false;
  }

  ledger.reported.add(id);
  ledger.outcomes += 1;

  return true;
};
