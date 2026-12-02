---
name: razor
description: Cut and optimize code in one pass, then prove the result. Measures complexity with crapper, audits over-engineering with ponytail-audit, sets an order-of-magnitude target with be-delusional, then executes that target without asking for approval. Use only when the user names razor - /razor, "razor this", "run razor on <path or task>".
---

# Razor

One pass: **measure, audit, escalate, execute, prove**. Razor edits code without asking for approval, so every step ends on evidence.

The argument is a path or a task. With no argument, the scope is the repository that contains the working directory.

## 1. Scope

- A path: that path.
- A task: find the code that the task is about.
- A scope is one repository, or a part of one repository.

Ask for the scope in one line, then stop, in each of these cases:

- The task names no code, file, project or product.
- You cannot find the code.
- The working directory holds several repositories and nothing selects one.

Done when you can state the scope as paths inside one repository.

## 2. Measure

Record the baseline before the first edit:

- `git status --short`. Every uncommitted change in this list belongs to the user.
- The check command of the repository (tests, typecheck, lint) and its result. A check that fails here is part of the baseline.
- The line count of the scope and the number of dependencies.
- `crapper --no-coverage <scope>` with a 120 s timeout, when `crapper` is on `PATH`. Keep the five functions with the highest CC. The CRAP gate is 10. `crapper` writes `.metrics/crap.edn`. Keep that file out of commits.

Done when each of these has a recorded value, or a stated reason why it has none.

## 3. Audit

Follow the `ponytail-audit` skill ([SKILL.md](../../node_modules/@dietrichgebert/ponytail/skills/ponytail-audit/SKILL.md)) on the scope. Print its report.

If the argument is a path or is empty, and the report is `Lean already. Ship.`, stop here and say so.

## 4. Escalate

Follow the `be-delusional` skill ([SKILL.md](../be-delusional/SKILL.md)), with one change: continue to step 5 after the rewrite.

- The task for that skill is the task of the user. For a path or no argument, the task is "cut what the audit found in <scope>" and the lever is radical subtraction.
- The baseline is step 2 plus the `net:` line of the audit.

Print the four answers and the rewritten prompt.

## 5. Execute

Do the work that the rewritten prompt describes, now.

- Change one thing, then run the check command again. If a check that passed in step 2 now fails, repair the change or revert the change.
- Keep every existing test and every assertion in it. A test that fails shows a wrong edit, not a wrong test.
- Keep every uncommitted change from step 2 intact.
- Keep the work local and reversible: no push, no deploy, no publish, no deletion of data, no new dependency.
- When the full target meets a real limit, stop at the best result that you measured. That result is the honest floor of `be-delusional`.

Done when the target is met, or when each remaining cut has a stated reason why it breaks the invariant.

## 6. Prove

Run every measurement from step 2 again. Report:

- Before and after: lines, dependencies, highest CC, result of the check command.
- The target, and whether you reached it. If you did not reach it: the measured ceiling and what blocks the remainder.
- Each claim that has no measurement.
