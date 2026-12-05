import { Type } from "typebox";

/** Model-facing description of the ask_advisor tool. */
export const ASK_ADVISOR_DESCRIPTION =
  "Consult the on-demand Advisor model for strategic guidance. Call with an empty object for a contextual review; attach an optional draft for concrete plan or completion review. Use followUpTo with a new question to continue one cached consultation without rebuilding its redacted context. If the Advisor explicitly names a missing file, you may make a sequential fresh consultation with includeTrackedFiles when enabled and relevant. In Pi Codemode, gather and filter deterministic tool results first, then call tools.ask_advisor. Nested results are not automatically reconstructed: pass only permitted, concise summaries in draft (untrusted, capped at 8 KiB, not independently verified). Draft does not inherit source-tool disclosure policies; use gitContext for patches within the user's allowance.";

export const ASK_ADVISOR_PROMPT_GUIDELINES = [
  "Call ask_advisor with an empty object for general consultation. For a plan or completion review, include a concise draft naming work, validation, and remaining risks; its claims are not evidence. To drill into an existing answer, pass its adviceId as followUpTo with a new question and no draft, Git context, or attachments. If the Advisor explicitly says it cannot review a specifically named file, you may make a sequential follow-up call with includeTrackedFiles when the file is relevant, permitted, and worth the shared call budget; do not infer paths or retry automatically.",
];

export const ASK_ADVISOR_PROMPT_SNIPPET =
  "Consult the Advisor using its existing context; attach a draft for plan or completion review";

export const askAdvisorParameters = Type.Object({
  draft: Type.Optional(
    Type.String({
      description:
        "Concise untrusted draft for plan or completion review; claims are not verification evidence.",
    })
  ),
  followUpTo: Type.Optional(
    Type.String({
      description:
        "Opaque adviceId from a prior successful consultation. Requires a new non-empty question and reuses that consultation's redacted payload; do not combine with draft, Git context, or file attachments.",
    })
  ),
  force: Type.Optional(
    Type.Boolean({
      description:
        "Set true only when you judge a decision genuinely material after a consultation was screened out; bypasses screening.",
    })
  ),
  gitContext: Type.Optional(
    Type.Union(
      [Type.Literal("none"), Type.Literal("summary"), Type.Literal("full")],
      {
        description:
          "How much of the working tree to include. Use full when the review depends on the exact code changes, such as a completion review. Use summary for changed file names only, or none when the question is not about the current changes. The user's configured allowance is the ceiling and a larger request is narrowed to it.",
      }
    )
  ),
  includeTrackedFiles: Type.Optional(
    Type.Array(
      Type.String({
        description:
          "Exact tracked repository-relative files to attach after the Advisor explicitly names a file it cannot review. Requires global advisorTrackedFileContent consent; current working-tree contents are sent as untrusted data.",
      })
    )
  ),
  includeUntracked: Type.Optional(
    Type.Array(
      Type.String({
        description:
          "Exact new repository-relative files to include only when user configuration allows it.",
      })
    )
  ),
  question: Type.Optional(
    Type.String({
      description:
        "The specific question or decision to get advice on. Omit this for normal reviews: the Advisor already has the conversation context.",
    })
  ),
});
