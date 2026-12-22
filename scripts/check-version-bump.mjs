// Every push to main is an update, and Pi shows release notes only when the version increases.
// Usage: node scripts/check-version-bump.mjs <commit before the push>
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const before = JSON.parse(
  execFileSync('git', ['show', `${process.argv[2]}:package.json`], { encoding: 'utf8' }),
).version;
const after = JSON.parse(readFileSync('package.json', 'utf8')).version;
const [a, b] = [after, before].map((version) => version.split('.').map(Number));
const index = a.findIndex((part, i) => part !== b[i]);
if (index === -1 || !(a[index] > b[index])) {
  console.error(`package.json version must increase on main: ${before} -> ${after}`);
  process.exit(1);
}
