import assert from 'node:assert/strict';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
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

const guides = ['README.md', ...globSync('extensions/*/README.md')];

test('README links, repository paths and headings are valid', () => {
  for (const file of guides) {
    const text = readFileSync(file, 'utf8').replace(/^```[^]*?^```/gm, '');
    const headings = text.match(/^## .+$|^### .+$/gm) ?? [];
    assert.equal(new Set(headings).size, headings.length, `${file} has two sections with the same heading`);
    for (const [, link] of text.matchAll(/\]\((?![a-z]+:|#)([^)#\s]+)[^)]*\)/g))
      assert.ok(existsSync(join(dirname(file), link)), `${file} links to missing ${link}`);
    for (const [, path] of text.matchAll(/`((?:extensions|tests|docs|bench)\/[\w./-]+)`/g))
      assert.ok(existsSync(path) || existsSync(join(dirname(file), path)), `${file} names missing ${path}`);
  }
});

test('README names only skills that this package ships', () => {
  const roots = pkg.pi.skills;
  for (const [, name] of readFileSync('README.md', 'utf8').matchAll(/\/skill:([a-z-]+)/g))
    assert.ok(roots.some((root) => existsSync(join(root, name, 'SKILL.md'))), `README names missing skill ${name}`);
});

test('root instructions stay below 400 bytes', () => {
  // The ablation found no gain from longer instructions. Put a new rule in a test or lint instead.
  assert.ok(readFileSync('AGENTS.md').length <= 400);
});
