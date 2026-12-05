---
name: rust-engineering
description: Write, fix, review, or refactor Rust. Use for Rust source, Cargo manifests and features, borrow checker errors, public crate APIs, async code, unsafe or FFI boundaries, and Rust verification.
---

# Rust engineering

1. **Read the crate contract.** Find the affected workspace members, callers, and tests. Read local instructions, Cargo manifests, toolchain pin, CI commands, and feature/target requirements. Distinguish the active compiler (`rustc -Vv`) from the declared MSRV (`rust-version`, possibly inherited from the workspace). Preserve both the supported toolchains and public behavior unless the task changes them.
2. **Set a baseline.** Run the narrowest existing check that covers the change. For a bug, add or identify a behavioral check that fails for the reported reason. For a refactor, preserve outputs and error behavior. If the baseline is blocked or already red, record the command and why.
3. **Make the smallest change.** Follow the existing crate's conventions. Prefer safe code and existing dependencies. Add a dependency, feature, or toolchain requirement only when the task needs it and the compatibility cost is clear.
4. **Verify and report.** Prove the changed behavior first, then run the relevant crate and CI gates. Use [Cargo checks](references/cargo-checks.md) to select flags and distinguish what ran from what remains unchecked.

## Decisions the compiler cannot make

- **Ownership:** Borrow data when the callee only reads it. Move data when the callee consumes it. Own a copy when its lifetime must outlast the caller or independent ownership is the API contract. Use `Arc` for shared ownership, not to avoid choosing an owner. Explain a necessary clone at the point where the ownership decision matters.
- **Borrow errors:** Identify the owner, the conflicting borrows, and where each borrow stops. Shorten the borrow, split disjoint fields, or change who owns the value. Add a lifetime parameter only to express an actual relationship. Do not make the value `'static` just to satisfy a signature.
- **Errors:** Return `Result` for recoverable failure and `Option` for absence that needs no cause. Preserve error sources at useful boundaries. Use panics for documented programmer errors or internal invariants, not external inputs. Follow the crate's existing error conventions; do not add an error crate just for one enum.
- **Public API:** Match caller ownership needs, choose simple names and types, and avoid exposing implementation details. Check downstream compile compatibility, feature combinations, and error behavior when changing a public signature or trait. Document constraints, errors, panics, and safety obligations where they apply.
- **Async, concurrency, unsafe, or FFI:** Read [Boundary checks](references/boundaries.md). Use only the sections relevant to the diff.
- **Performance:** Measure the representative release workload before optimizing. Prefer removing unnecessary work and allocations to adding complexity. Report the workload and comparable before/after evidence; otherwise call the expected gain a hypothesis.

For the upstream material behind these decisions, see [Sources](references/sources.md).
