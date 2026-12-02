# Evidence-first design review

Use this Muse overlay for review, audit, critique, unslop, generic/template-looking UI, native-fit concerns, treatment, or follow-up work. It adapts public workflow ideas from unslop-anything v3.4.1 (https://github.com/erkamyaman/unslop-anything). It does not copy its detector or claim equivalent coverage.

This file coordinates the review. impeccable still owns UI design references, its detector, platform guidance, and command-specific rules.

## Modes

- **Review:** diagnose and report. Do not edit.
- **Scan:** run the available deterministic detector only, then triage verified hits. Do not add subjective findings or edit.
- **Treat:** diagnose first, then edit only the named scope after the user authorizes treatment. An explicit request to fix, treat, unslop, or redesign authorizes scoped edits. A broad heavy treatment still needs an approved direction unless the user already supplied one.
- **Follow-up:** re-check the same screens, tasks, and conditions as the previous visit. Compare resolved, partial, new, and unresolved findings. Do not expand scope or edit automatically.

If the user names a style, let impeccable own the style workflow. Do not turn a style request into a generic replacement theme.

## Scope profile

Select one profile before checking:

- **Web app:** task path, states, real controls and URLs, keyboard, focus, zoom, responsive widths, contrast, and performance leads.
- **Marketing site:** message, proof, primary action, content specificity, responsive layout, accessibility, and trustworthy claims.
- **Native app:** platform navigation, gestures, safe areas, keyboard, text scaling, touch targets, dark appearance, and device classes.
- **Prototype or mock:** interaction intent, copy, layout, states, and the stated viewport. Mark production behavior and performance as not checked unless tested.
- **Design file:** hierarchy, content, states, contrast, and platform fit. Mark code, runtime behavior, URLs, keyboard, and performance as not checked.
- **Live site without source:** rendered behavior and screenshots only. Mark source structure and implementation fixes as not checked; propose changes rather than pretending to have applied them.

Write Reviewed and Not checked in the report. A skipped check is not a pass.

## Priority order

Severity overrides this order. A blocked core task, misleading content or state, inaccessible primary control, clipped content, or broken recovery path is first even when the visual issue looks more obvious.

For ordinary findings, inspect in this order:

1. User friction: blocked, interrupted, buried, moved, late, or misleading core actions.
2. Truth: failed loads shown as empty, invented metrics, false claims, wrong labels, or success without a completed action.
3. States and input: loading, empty, error, offline, pressed, focus, disabled, keyboard, and recovery paths.
4. Access and platform fit: names, focus, contrast, text scaling, touch targets, native navigation, gestures, safe areas, zoom, and real web controls.
5. Performance: static leads first, profiled results only when a real profile was run.
6. Specificity: whether the screen belongs to this product or could belong to any template.
7. Polish: spacing, typography, color, motion, and decorative details.

## Evidence contract

- A detector hit is a lead. Read the surrounding code and confirm its effect in this product before reporting it.
- A clean detector run is not a clean review. No-hit results do not cover user friction, truthfulness, visual specificity, or runtime behavior.
- Code can support structural findings. Rendered appearance, interaction, accessibility behavior, and performance need the matching browser, simulator, device, or profiler check.
- If a visual or runtime check did not run, say not verified and give the reason. Do not convert an estimate into a finding or a pass.
- Cite the source file and line that the user can edit, not a generated bundle or screenshot filename.
- Every finding names severity, location, user impact, and a concrete fix. Group repeated instances under one root cause with a count.
- Keep performance as Not profiled unless profiling produced evidence. Static code only gives leads.

High-severity checks include unnamed or unreachable primary controls, missing visible focus, clipped content at a relevant text or zoom size, meaning conveyed by color alone, destructive actions without undo or confirmation, and errors with no recovery path.

## Treatment decision

Before planning edits, classify the case:

- **Heavy:** broad generated or platform-mismatch signals, or a core task is materially impaired. Write a direction before editing.
- **Light:** the product identity and structure work. Fix verified findings only. Keep larger ideas in the report.
- **Healthy:** say so. Offer two or three small, concrete refinements and stop until the user chooses one.

For a heavy case, the direction has five short lines:

- **Product:** what it does and for whom.
- **Use:** where and how people use it. This determines density, targets, and contrast.
- **Character:** two or three concrete words. Avoid generic labels such as modern, sleek, or premium.
- **Bright spot:** the content or state that deserves the strongest attention.
- **Signature:** one repeatable detail that belongs to this product.

Preserve confirmed brand, product truth, behavior, data flow, analytics, navigation, and familiar controls unless the user explicitly changes them.

## Fix ladder

Use the first rung that solves the verified problem:

1. Delete the unnecessary element or rule.
2. Use the platform-native element or behavior.
3. Reuse an existing token, component, or pattern.
4. Correct the value or state at the owning layer.
5. Add a new token or wrapper only when the earlier rungs cannot satisfy the brief.
6. Add a dependency or new abstraction only after explicit approval and a demonstrated need.

Do not swap one generic visual default for another. Keep the product's content, nouns, brand, and signature visible.

## Verification contract

Use one batched verification pass for the relevant profile: required widths or device classes, light and dark when supported, large text or zoom when relevant, changed controls by keyboard or touch, and loading/empty/error/offline states in scope.

For treatment:

1. Run the detector or static checks on changed targets when the loaded specialist supports them.
2. Inspect the rendered result once and batch the material fixes.
3. Recheck the same evidence once.
4. Stop. If acceptance remains unmet, or the treatment introduced a regression, report the failed conditions and blockers. Do not claim completion or start an unbounded polish loop.

For follow-up, use the same scope and evidence conditions as the previous visit. Report regressions and unresolved findings even when the detector is clean.

## Durable decisions and report

Read existing PRODUCT.md, DESIGN.md, surface briefs, and project instructions before review. Record accepted exceptions and brand decisions in the existing project context. Create a .muse/chart.md only when repeated Muse reviews need a durable record and no existing context file owns those decisions; do not create it by default.

Report:

- Method and scope profile.
- Reviewed surfaces and top tasks.
- Verdict and the highest-impact findings first.
- Severity, location, impact, and fix for each finding.
- Positive decisions that should survive treatment.
- Accepted exceptions and their reason.
- Not checked items, including performance when it was not profiled.

Use numeric scores only when the loaded specialist defines the scoring model. Never invent a score to make a review look complete.