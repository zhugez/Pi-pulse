import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

// Pi does not export its changelog parser, so load the file that Pi itself runs.
const { getNewEntries, parseChangelog } = await import(
  new URL('../node_modules/@earendil-works/pi-coding-agent/dist/utils/changelog.js', import.meta.url).href
);
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const versionOf = (entry) => `${entry.major}.${entry.minor}.${entry.patch}`;

test('Pi shows the notes of the current version exactly once after an update', () => {
  const entries = parseChangelog('CHANGELOG.md');
  assert.equal(versionOf(entries[0]), pkg.version, 'package.json version needs a matching CHANGELOG.md section on top');
  assert.ok(entries[0].content.split('\n').slice(1).join('').trim(), 'the current version has no release notes');
  assert.deepEqual(getNewEntries(entries, pkg.version), []);
  for (const [index, entry] of entries.entries())
    assert.equal(getNewEntries(entries, versionOf(entry)).length, index, `${versionOf(entry)} is out of order`);
});

test('changelog headings are Unreleased first, then dated versions', () => {
  const [first, ...releases] = readFileSync('CHANGELOG.md', 'utf8').match(/^## .*$/gm);
  assert.equal(first, '## Unreleased');
  for (const heading of releases) {
    const date = /^## \[\d+\.\d+\.\d+\] - (\d{4}-\d{2}-\d{2})$/.exec(heading)?.[1];
    assert.ok(date && new Date(date).toISOString().startsWith(date), `${heading}: use "## [x.y.z] - YYYY-MM-DD"`);
  }
});

test('every manifest entry path exists', () => {
  for (const path of Object.values(pkg.pi).flat()) assert.ok(existsSync(path), path);
});

test('README names the package license', () => {
  assert.equal(readFileSync('README.md', 'utf8').match(/^## License\n\n(.+)$/m)?.[1], pkg.license);
});
