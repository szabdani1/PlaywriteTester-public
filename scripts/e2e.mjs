// Runs the end-to-end tests (tests/e2e): builds the UI, then runs the test
// files four at a time (each has its own ports and folder, see harness.ts),
// the slowest first so they finish together.
//
//   npm run test:e2e                    every file
//   npm run test:e2e -- tester runs     the files whose names contain a word
//
// PWT_E2E_CONCURRENCY sets how many files run at once (1: one after another).
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Started first: they take the longest. */
const SLOW = ['tester', 'app-lifecycle', 'recorder'];

const words = process.argv.slice(2);
const rank = (f) => {
  const i = SLOW.indexOf(f.replace(/\.test\.ts$/, ''));
  return i < 0 ? SLOW.length : i;
};
const files = readdirSync(path.join(root, 'tests', 'e2e'))
  .filter((f) => f.endsWith('.test.ts') && (words.length === 0 || words.some((w) => f.includes(w))))
  .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
  .map((f) => path.join('tests', 'e2e', f));
if (files.length === 0) {
  console.error(`No e2e test file matches: ${words.join(', ')}`);
  process.exit(1);
}

const build = spawnSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
if (build.status !== 0) process.exit(build.status ?? 1);

const concurrency = Number(process.env.PWT_E2E_CONCURRENCY ?? 4);
const run = spawnSync(process.execPath, ['--import', 'tsx', '--test', `--test-concurrency=${concurrency}`, ...files], { cwd: root, stdio: 'inherit' });
process.exit(run.status ?? 1);
