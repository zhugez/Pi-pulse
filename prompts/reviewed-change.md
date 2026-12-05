---
description: Implement a change and verify it against the agreed requirements.
argument-hint: "<change and constraints>"
---

Make this change: $ARGUMENTS

1. **Scope.** State what must change, what must stay the same, and how to verify both. Ask before editing only if a missing decision changes the intended behavior or the risk.
2. **Baseline.** Record the starting commit and working-tree state. Run the smallest relevant check before editing. For a bug, reproduce the reported failure with a test when feasible. Confirm the test fails for the expected reason. If you cannot establish a baseline, report why.
3. **Implement.** Make the smallest change that meets the acceptance criteria. Work directly unless the user authorized delegation. If multiple authorized agents will edit in parallel, assign one writer per isolated worktree. Use the existing pi-subagents worktree support from a clean checkout. If isolation is blocked, report why; keep parallel writers out of a shared checkout.
4. **Review.** Check requirements and code quality separately. First, compare the exact diff and test results with each acceptance criterion. Then check for regressions and uncovered cases. If the user authorized independent review, give a fresh read-only reviewer the acceptance criteria, exact diff or diff artifact, base commit, and test results. Keep the review read-only. Address confirmed findings and re-run affected checks.
5. **Report.** List the criteria met, exact checks and results, and anything still unverified. Use the repository's commit rules. Push, merge, or delete branches or worktrees only with authorization. Preserve worktree changes until their patch or commits are accounted for.
