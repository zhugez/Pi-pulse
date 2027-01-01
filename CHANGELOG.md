# Changelog

## Unreleased

### Changed

- ExoMind: recall finds a note as soon as you save it with `exom_capture` or `/remember`. Before, new notes stayed hidden until you ran `exom index` yourself.
- Antigravity Pool: long transcripts compact at the `compaction.reserveTokens` threshold you set for the model, and at 80% of the window at the latest. Before, the transcript always waited for 80%. `ANTIGRAVITY_CONTEXT_GUARD_TOKENS` still takes priority.
- BTW: the side chat's header shows its state in the accent color while a tool runs and stays quiet when idle, so you can tell at a glance whether it is busy.
- UI: the streaming spinner is now a breathing bloom — a charm that swells from a dim speck to an accent flower and back — in your theme's colors, replacing the plain dot.
- UI: the always-on panels — session footer, usage dock, goal, todo, the Antigravity live panel and the BTW side chat — now wear the accent border that the dialogs already use, so every Pi Pulse box reads as one set. Goal progress and budget show as a slim `━` gauge instead of block bars.

- Antigravity Pool: the live `agy` tool and plan panel keeps each entry on one line at any terminal width, with colored status icons and long paths shortened around the file name. It sits in a rounded box with small flower, heart and sparkle accents in your theme's colors.
- Antigravity Pool: permission requests from `agy` open in a compact dialog with the same cute styling. Long commands show two lines and say how many more are hidden.
- Todo: the task panel sits in the same rounded box, with a flower while work is open and a heart when all of it is done. The bottom border shows how many tasks are hidden, or the key that expands a collapsed panel.
- Advisor: the model pickers and the Ask Advisor dialog use the same box, with key hints in the bottom border. The pickers always show your position in the list, and long model names keep their endings. In Ask Advisor, an arrow marks the selected button.
- Goal: the live goal panel and the task, controls, escape, questionnaire and confirmation dialogs use the same rounded box, with progress and budget chips.
- BTW: the side panel shows its state, cache/cost and model badge in a boxed header and notes earlier lines when a thread is long.
- Usage: the telemetry dock boxes multi-row health and session details while keeping the single-row compact form; the clean session footer is boxed too.
- Advisor: settings lists and their submenus share the same boxed style as the model pickers.
- Antigravity Pool: sign in from Pi with `/login` or `/antigravity.acp login`. Both now run `agy login`, which works when a Google session is already active, and show the sign-in link in Pi.
- Usage: automatic model checks and `/usage check` now cover `meoai` and `museapi` models as well as `xingchiapi`. Each check sends a short request that can use credits.

### Removed

- Usage: HMS quota and model checks.

## [5.0.0] - 2026-12-30

### Breaking changes

- Antigravity Pool: requests now go through the official `agy` CLI. Install `agy` and run `agy login`. Pi no longer signs in to Google or calls Google directly, because Google answered those requests with a generic 429 in our tests.
- Antigravity Pool: one account at a time. `agy` owns the login, so `/antigravity.accounts`, account rotation, `/antigravity.migrate` and the `ANTIGRAVITY_BASE_URL`, `ANTIGRAVITY_TOKEN`, `ANTIGRAVITY_API_KEY`, `ANTIGRAVITY_PROJECT_ID` and `ANTIGRAVITY_USER_AGENT` variables are gone. Your saved credentials stay in place.
- Antigravity Pool: remove models that `agy` does not list: Gemini 4 Argon, all Gemini 3.x and 2.5 models, Claude Opus 4.6, Claude Sonnet 4.6 and GPT-OSS 120B. Select another model if a saved setting uses one of these.

### Added

- Antigravity Pool: Gemini Helium and Gemini Neon, and the `xhigh` thinking level where `agy` offers it. The model list shows what your `agy` account can use.
- Antigravity Pool: `/antigravity.acp` shows the `agy` session, changes its permission mode, runs `agy` slash commands, and resets the session or signs in.

### Changed

- Antigravity Pool: Pi still runs and shows its own tools. `agy` also has built-in tools; Pi asks you when `agy` requests permission for one, and refuses in headless runs.
- `google_search` and `generate_image` run through `agy`. `generate_image` accepts reference images and no longer accepts `model`.
- `/usage` reads the Antigravity quota from `agy usage`.

## [4.0.0] - 2026-12-23

### Breaking changes

- Remove 27 bundled skills: `agent-browser`, `ask-matt`, `chrome-extensions`, `exomind`, `git-guardrails-claude-code`, `graphify`, `humanizer`, `impeccable`, `implement`, `modern-web-guidance`, `resolving-merge-conflicts`, `retro`, `rust-engineering`, `teach`, `to-questionnaire`, `to-spec`, `to-tickets`, `traceveil`, `triage`, `wait-what`, `wayfinder`, `witr`, `wizard`, `writing-beats`, `writing-for-agents`, `writing-fragments`, `writing-shape`. In a test on two tasks in this repository, bundled skills did not improve the result. Copies you installed elsewhere stay in place. The `/traceveil` command and the ExoMind tools work as before.

## [3.5.0] - 2026-12-23

### Changed

- Advisor: `/advisor-models` opens a menu with the Executor, Advisor and fallback models. Select one to change only that model. Before, the command asked for all three each time. Each change is saved at once, and Esc closes the menu.

### Fixed

- Claude CLI: wait up to 30 seconds, not 5, for the `claude --version` check before a new CLI process starts. A slow check failed with `spawnSync /bin/sh ETIMEDOUT`.
- Advisor: a failed gate request no longer blocks every tool call until reload. It blocks only the repeated call, and the next repeat asks the Advisor again. This also applies when `gateFailureMode` is `block-session`, which now blocks the session only when the Advisor answers `blocked`.
- Advisor: when Anthropic hands a reply to another model midway, Pulse asks that model directly. Before, the consultation failed with `unsupported mid-output model fallback`. A configured fallback Advisor model still takes priority.
- Advisor: `/advisor-models` and `/advisor-settings` no longer offer the current Advisor model as its own fallback. That choice always failed.

## [3.4.3] - 2026-12-14

### Changed

- Git ignores the CocoIndex Code index directory (`.cocoindex_code/`) in the Pulse checkout.

## [3.4.2] - 2026-12-14

### Changed

- Remove the `@typesafe-ai/sdk` dependency and the Jev provider modules that no code loaded. Installs are smaller. Advisor and Jev work as before.
- Simplify Goal internals: ledger validation, goal state, lifecycle events and drafting. Goal commands, tools and saved goals work as before.

## [3.4.1] - 2026-12-14

### Fixed

- Advisor now saves the model and reasoning level you select and uses them for the next consultation.
- Pressing Enter immediately after a search in `/advisor-models` now selects the matching model instead of the previous result.

## [3.4.0] - 2026-12-07

### Added

- Ask Clef Flash after 3 consecutive failed tool calls whether the agent is repeating a failing approach. When P(stuck) is high, add a banner to the tool result and notify you. Turn it off with `CLEF_STUCK=0`.

## [3.3.0] - 2026-12-06

### Added

- Use `rust-engineering` for Rust changes that need ownership, API, Cargo, or safety checks.

### Changed

- Large extension files are split into smaller modules, and shared helpers are reused across extensions. Commands, tools and settings work as before.

## [3.2.0] - 2026-12-05

### Added

- Use `/reviewed-change` to check a change against its requirements and review code quality separately.

## [3.1.0] - 2026-12-05

### Added

- Use `/skill:humanizer` to edit prose in the writer’s voice without changing its meaning. The skill runs only when called explicitly.

## [3.0.0] - 2026-12-04

### Breaking changes

- Use `/skill:razor [path | task]` instead of `/razor`. The old command wrote a prompt. The skill applies changes without asking for approval and measures the result.

### Added

- Use `/skill:impeccable` to review and improve web and native interfaces.
- Use `/skill:muse` to choose a design skill and verify design changes against evidence from the interface.

### Changed

- Razor uses a 15-minute budget by default. It asks what to measure if a speed task gives no metric. It keeps a speed change only when the gain exceeds measurement noise.
- For free-text tasks, Razor identifies the relevant code before it runs `crapper`. It no longer scans the whole working directory by default.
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
- Alternate path spellings such as `@src/a.ts` and `~/…` can platform verifier boundary alignment the overlap confirmation. This release does not fix that limitation.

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
