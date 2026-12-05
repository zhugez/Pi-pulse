# Cargo checks

Use repository CI commands first. When the repo does not specify commands, adapt these examples for a member named `my-crate`:

| Need | Example |
| --- | --- |
| Regression test, then member tests | `cargo test -p my-crate test_name`, then `cargo test -p my-crate` |
| Format check without modifying the tree | `cargo fmt --all -- --check` |
| Lint the member's buildable targets | `cargo clippy -p my-crate --all-targets` |
| Compile for the minimum supported toolchain | `cargo +<msrv> check -p my-crate` with the supported feature set |
| Check unsafe code dynamically when Miri is configured | `cargo +<repo-nightly> miri test -p my-crate` |

Replace the toolchain tokens with actual toolchain names. If they are missing, report the gap rather than changing the pinned toolchain or silently installing tools. Use `--locked` for Cargo build/test/lint commands when the checkout has a checked-in lockfile or CI requires it. Explain lockfile changes rather than regenerating it without a reason.

Add `--workspace`, additional feature sets, or targets when the change crosses those boundaries. Use `--all-features` only when features are compatible together. Check `--no-default-features` when the crate supports it and the change affects an optional or default path. A successful default test run does not establish cross-target support, MSRV support, or coverage of other feature combinations.

For a bug, show the same behavioral test failing before and passing after the fix when feasible. Select observable checks: returned values, documented error variants, state transitions, compile compatibility, or end-to-end output. Keep unrelated formatter or lint churn out of the diff. Do not suppress diagnostics or exclude existing failing tests to make checks pass. Report exact commands, feature/target choices, failures, and checks not run.
