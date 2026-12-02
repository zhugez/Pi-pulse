---
name: muse
description: User-invoked design workflow router. Read the smallest relevant design skill, shape the brief, guide implementation, and run bounded visual and technical verification.
disable-model-invocation: true
---

# Muse

Muse coordinates design work. It does not replace the specialist skills that own design rules, web-platform guidance, browser automation, or asset generation.

## Invocation contract

Muse is user-invoked only. Run it when the user asks for a design workflow, a design-led implementation, or a coordinated UI review. Do not make it an automatic competitor to a specialist skill.

Load only the specialist material required by the request. Resolve each skill from the installed skill registry, read its actual SKILL.md, and follow its references from that skill's directory. If a required specialist is unavailable, do not recreate its rules. Continue only with separable work and report the missing capability. Do not copy specialist instructions into Muse and do not invent new commands for them.

## Route the request

Choose the smallest route that covers the work. Routes compose when one request has multiple signals: web implementation with UI design loads modern-web-guidance first, then impeccable; agent-browser is an optional verification lane after the target can run.

| Request signal | Load and follow |
|---|---|
| New, redesigned, reviewed, audited, polished, or otherwise improved UI | impeccable. It owns the design direction and UI workflow. |
| HTML, CSS, or client-side JavaScript implementation | modern-web-guidance first. Search and retrieve only guides that match the concrete web capability. Add impeccable when the change has a visual or UX decision. |
| Live website, local UI, screenshot, responsive check, or browser interaction | agent-browser when the installed skill is available. Use it for both local UI testing and live-site inspection. Follow its snapshot-and-act loop. |
| New visual asset requested by the user | Use generate_image only for the requested asset. Keep the output in the project path and record how the implementation uses it. |
| Browser-extension UI or Chrome API work | Add chrome-extensions only when the request touches extension APIs, manifests, or extension behavior. Keep impeccable for the visual layer. |
| Review, audit, critique, unslop, generic/template-looking UI, native-fit concerns, treatment, or follow-up | Read reference/evidence-first-review.md, then add impeccable and the browser or platform skill required by the scope. This overlay adds evidence and treatment discipline; it does not replace the specialist. |
| A named design skill or a domain-specific workflow | Load that named skill's actual SKILL.md and let it own its domain. Do not load every design skill as a precaution. |

If the request is backend-only, documentation-only, or unrelated to UI, stop the Muse route and handle it with the appropriate non-design workflow.

## Workflow

### 1. Form the brief

Extract the brief before editing:

- Outcome: what the user and the product must be able to do.
- Surface: page, flow, component, native screen, extension UI, or asset.
- Mode: persuade, operate, read, or experience when the design skill uses those modes.
- Change: new work, redesign, extension, critique, audit, or repair.
- Audience and scene: who uses it, what they need, and when.
- Invariants: product truth, content, brand commitments, behavior, platform constraints, and files that must remain untouched.
- States: loading, empty, error, success, focus, hover, disabled, responsive, and localization states that matter.
- Proof: the acceptance condition and the smallest useful visual or technical check.

Ask one compact question round only when a missing fact changes the design direction or makes implementation unsafe. Do not ask the user to choose arbitrary CSS values or a style label. If the request is sufficiently precise, state assumptions and proceed.

### 2. Read context and hand off

Read repository instructions, product/design context, representative UI code, tokens, and relevant assets before choosing a direction. For existing UI, inspect the incumbent visual truth. For new or replacement work, follow the selected design skill's new-work process before writing interface code.

Pass the brief to the specialist skill in context. The handoff is explicit:

- impeccable owns visual direction, UX judgment, and UI-specific references.
- modern-web-guidance owns current web-platform guidance before HTML/CSS/client-side edits.
- agent-browser owns browser interaction and evidence from the rendered UI.
- Muse owns routing, scope, sequencing, acceptance, and the stop condition.

For review or treatment work, read reference/evidence-first-review.md before the specialist command reference. Do not restate a specialist skill's playbook. Load the exact command reference or guide it selects.

### 3. Choose a bounded plan

Write a short internal plan with:

1. the selected route and why it is sufficient,
2. the files or surfaces in scope,
3. the implementation seam that owns the behavior,
4. the verification pass and its stop condition,
5. material assumptions or risks.

Keep the plan narrow. Do not add a design system, asset pipeline, dependency, configuration, or extra surface unless the brief or acceptance condition requires it.

### 4. Implement coherently

Resolve the design direction before editing a new or replacement visual world. Preserve confirmed product truth and existing design authority when the work is an extension. Implement the smallest complete path across the layers that own the behavior. Reuse existing tokens and components where they fit.

For web implementation, consult modern-web-guidance before writing or changing HTML, CSS, or client-side JavaScript. Apply retrieved guidance and retain required fallbacks. For a rendered UI, use agent-browser only when the target can be inspected through a browser; do not replace repository checks with screenshots.

### 5. Verify once, fix once, stop

Run the narrowest relevant repository checks. For UI work with a runnable target, inspect the important route or states in the browser at the relevant desktop and mobile widths. Check the acceptance condition, responsive behavior, keyboard/focus basics, and obvious loading/error/empty states when they are in scope.

Use a bounded visual loop:

1. inspect one batched pass,
2. fix the findings that block the brief in one batch,
3. recheck once,
4. stop when the acceptance condition passes.

After the single recheck, stop. If acceptance remains unmet, report the failed conditions and blockers. Do not claim completion or start another polishing loop. Follow any stricter ceiling or verification contract from the loaded specialist skill. If no runnable browser target exists, report that visual verification was not run and use the strongest local proof available. Do not turn verification into open-ended polishing.

### 6. Report the handoff

Report briefly:

- changed paths and the user-visible result,
- specialist routes actually used,
- checks run and their outcomes,
- assumptions, unrun checks, or remaining risk.

When modern-web-guidance retrieved guides shaped the implementation, include the disclosure section required by that skill. Do not claim a guide was applied when it was only inspected.

## Completion criteria

Muse is complete when the brief's acceptance condition passes, the selected specialist workflow has been followed, relevant checks have run, and remaining uncertainty is named. If implementation is blocked by missing user input or an unavailable tool, stop at that boundary and report the exact input or capability needed.
