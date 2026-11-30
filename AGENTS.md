# Release notes

For every update published to this repository's default branch:

1. Increase `package.json` version once for the release. Use SemVer.
2. Add a matching `## [x.y.z] - YYYY-MM-DD` section to `CHANGELOG.md`. Describe the changes users receive.
3. Keep unfinished notes under `Unreleased`. Pi ignores this heading when displaying updates.
4. Include the version and release notes in the published update. Use Pi's native Extension Updates notice.

Verify that Pi's changelog parser finds the new version and returns no new entries after that version is marked seen.
Notices appear once in a new, empty interactive session after an update. Existing or resumed sessions do not show startup notes.
