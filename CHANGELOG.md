# Changelog

## Unreleased

### Changed

- `/razor [path | task]` is now the `razor` skill (`/skill:razor`). It measures the scope, runs `ponytail-audit`, sets a `be-delusional` target, then executes that target and measures again. It edits code without asking for approval. In 2.1.0 it stopped after it wrote a prompt.
- `razor` has a 15-minute budget, asks what to measure when a task only says "slow" or "lag", and keeps a speed change only when the gain is larger than the measurement noise.

### Fixed

- `/razor <task>` no longer blocks for up to 120 s. Free text went to `crapper` as a path, and `crapper` scanned the whole working directory. The agent now finds the code that the task is about and runs `crapper` only on that code.
- `/pnt-opt` shows a notice while `crapper` runs.

## [2.1.0] - 2026-12-03

### Added

- Add `/razor [path]`: the `/pnt-opt` audit followed by a `be-delusional` radical-subtraction prompt, in one turn.

## [2.0.0] - 2026-12-01

### Breaking changes

- Remove the WorkBuddy and Alpakyros Pool providers, their `/workbuddy` command and the Alpakyros usage entry.
- Use Bun instead of pnpm for installs, scripts and CI (`bun install`, `bun run check`). Tests and Pi still run on Node.

### Added

- Add `/btw` side questions with access to the main request’s tools, including `codemode`. Prompt cache reuse is best effort.
- Use `/btw -r` for read-only questions and `/btw:inject` to send the thread to the main agent.
- Add subdirectory context: reading a file below the working directory appends intermediate `AGENTS.md` or `CLAUDE.md` files once per context. `PI_SUBDIR_CONTEXT=0` disables it.
- Add a desktop notification when a TUI run settles. `PI_NOTIFY=0` disables it.

### Fixed

- Prevent the Invar setup offer from blocking RPC startup.

### Changed

- Invar, goal and advisor status badges now use the same layout.

### Known limitations

- `/btw` threads remain in memory. Side usage does not contribute to the main session’s cost totals.
- `/btw` overlap checks cover `write` and `edit`, including symlink aliases. Bash and direct script writes are outside these checks.
- Alternate path spellings such as `@src/a.ts` and `~/…` can bypass the overlap confirmation. This release does not fix that limitation.

## [1.3.0] - 2026-12-01

- Move the shared skill collection from Pi Capsule into Pulse. Keep bundled scripts and references with each skill.
- Add the `be-delusional` skill for explicitly requested prompt escalation.
- Keep scientific-engineering guidance connected to the installed Capsule operating guide and plan schema.

## [1.2.0] - 2026-11-30

- Record each published update with a new package version and matching release notes for Pi's Extension Updates notice.
- Add the on-demand `/traceveil` command for the current saved Pi branch, a synthetic demo and adapter guidance. Native CLI execution has time/output limits and reports remain in the UI.
- Bundle the Traceveil skill for explicitly authorized session diagnostics.

## [1.1.0] - 2026-11-02

### Changed

- Tool schemas import `Type` and `Static` from `typebox` instead of `@earendil-works/pi-ai`, which no longer re-exports them in its published types. Runtime behaviour is unchanged: pi resolves both to its own TypeBox.
- `StringEnum` is now a local helper (`extensions/shared/string-enum.ts`) returning a TypeBox `TUnsafe`, so `Static` keeps inferring the literal union. pi-ai 1.5.0 types its `StringEnum` as a pi-schema `Schema<T>`, which collapsed those properties to `unknown` under `tsc`.
- Development dependencies target pi 1.5.0.

### Added

- `code_exec` caps each command's buffered output at 64 MiB and reports truncation in stderr instead of returning silently incomplete output.
- Tests covering pi 1.5.0 tool-argument coercion (`tests/gemini-web-coercion.test.mts`).

### Fixed

- The `/goal-settings` controls dialog now reports pi as blocked on user input, so terminals that show program status no longer display pi as idle while the dialog waits.
