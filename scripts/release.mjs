// npm run release: PlaywriteTester as one zip for a Windows PC, without its
// sources:
//
//   release/PlaywriteTester-<version>-win-x64/       the folder (also kept unzipped, for testing)
//   release/PlaywriteTester-<version>-win-x64.zip
//
// The app is bundled and minified with esbuild (the daemon as ES modules;
// @pwt/routine, which routines import, as CommonJS); Playwright and axe-core
// go along as packages; Node.js is the official Windows build from nodejs.org
// (checked against its SHA-256), the same version as this one. A new
// workspace starts with the committed sizes (workspace/devices.yaml). Plain
// JavaScript (esbuild is a dev dependency).
import { createHash } from 'node:crypto';
import { execFileSync, execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const NODE = process.versions.node;
const NAME = `PlaywriteTester-${VERSION}-win-x64`;
const RELEASES = path.join(ROOT, 'release');
const OUT = path.join(RELEASES, NAME);
const APP = path.join(OUT, 'app');
/** What can't be bundled (Playwright starts its own processes and reads its files; axe-core's source goes into pages). */
const PACKAGES = ['playwright', 'playwright-core', '@playwright/test', 'axe-core'];
const EXTERNAL = [...PACKAGES, ...PACKAGES.map((p) => `${p}/*`), 'fsevents', 'bufferutil', 'utf-8-validate'];
const TAR = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';

const log = (text) => console.log(`release  ${text}`);

async function main() {
  log(`PlaywriteTester ${VERSION}, Node.js ${NODE}`);
  rmSync(OUT, { recursive: true, force: true });
  rmSync(`${OUT}.zip`, { force: true });
  mkdirSync(APP, { recursive: true });

  log('building the UI');
  execSync('npm run build', { cwd: ROOT, stdio: 'inherit' });
  cpSync(path.join(ROOT, 'apps/ui/dist'), path.join(APP, 'ui'), { recursive: true });

  log('bundling the app');
  await esbuild.build({
    entryPoints: {
      index: 'packages/core/src/index.ts',
      cleanup: 'packages/core/src/cleanup.ts',
      // A worker thread's file, beside the bundle (runs/manager.ts starts it).
      'redact-worker': 'packages/core/src/runs/redact-worker.ts',
    },
    absWorkingDir: ROOT,
    outdir: path.join(APP, 'dist', 'core'),
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    minify: true,
    legalComments: 'none',
    external: [...EXTERNAL, '@pwt/routine', '@pwt/routine/*'],
    // Bundled CommonJS packages (Fastify's) use require, __filename and __dirname.
    banner: {
      js: "import { createRequire as __pwtRequire } from 'node:module'; import { fileURLToPath as __pwtPath } from 'node:url'; import { dirname as __pwtDir } from 'node:path'; const require = __pwtRequire(import.meta.url); const __filename = __pwtPath(import.meta.url); const __dirname = __pwtDir(__filename);",
    },
    logLevel: 'warning',
  });

  log('bundling @pwt/routine (what routines import)');
  const routine = path.join(APP, 'node_modules', '@pwt', 'routine');
  await esbuild.build({
    entryPoints: { index: 'packages/routine/src/index.ts', flow: 'packages/routine/src/flow.ts', reporter: 'packages/routine/src/reporter.ts' },
    absWorkingDir: ROOT,
    outdir: routine,
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node22',
    minify: true,
    legalComments: 'none',
    external: EXTERNAL,
    // Its files find themselves (stack locations) as they would as ES modules.
    define: { 'import.meta.url': '__pwtImportMetaUrl' },
    banner: { js: "const __pwtImportMetaUrl = require('node:url').pathToFileURL(__filename).href;" },
    plugins: [
      {
        // flow.js uses index.js's test and secrets (one of each in a worker), not a copy of its own.
        name: 'routine-index',
        setup(build) {
          build.onResolve({ filter: /^\.\/index\.ts$/ }, (args) => (args.importer.endsWith(`${path.sep}flow.ts`) ? { path: './index.js', external: true } : undefined));
        },
      },
    ],
    logLevel: 'warning',
  });
  writeFileSync(
    path.join(routine, 'package.json'),
    `${JSON.stringify({ name: '@pwt/routine', version: VERSION, main: 'index.js', exports: { '.': './index.js', './flow': './flow.js', './reporter': './reporter.js', './package.json': './package.json' } }, null, 2)}\n`,
  );

  log(`packages: ${PACKAGES.join(', ')}`);
  for (const p of PACKAGES) cpSync(path.join(ROOT, 'node_modules', p), path.join(APP, 'node_modules', p), { recursive: true, dereference: true });

  log('workspace template (the committed sizes)');
  const templates = path.join(APP, 'templates', 'workspace');
  mkdirSync(templates, { recursive: true });
  writeFileSync(path.join(templates, 'devices.yaml'), execFileSync('git', ['show', 'HEAD:workspace/devices.yaml'], { cwd: ROOT }));

  log('docs and launcher');
  mkdirSync(path.join(APP, 'docs'), { recursive: true });
  cpSync(path.join(ROOT, 'README.md'), path.join(APP, 'docs', 'README.md'));
  cpSync(path.join(ROOT, 'docs/release/GETTING-STARTED.md'), path.join(OUT, 'GETTING-STARTED.md'));
  cpSync(path.join(ROOT, 'scripts/start.mjs'), path.join(APP, 'start.mjs'));
  // Batch files want Windows line endings.
  writeFileSync(path.join(OUT, 'PlaywriteTester.cmd'), readFileSync(path.join(ROOT, 'scripts/release/PlaywriteTester.cmd'), 'utf8').replace(/\r?\n/g, '\r\n'));

  await node();

  const build = buildId([path.join(APP, 'dist'), path.join(APP, 'ui'), routine, path.join(APP, 'start.mjs')]);
  writeFileSync(path.join(OUT, 'release.json'), `${JSON.stringify({ name: 'PlaywriteTester', version: VERSION, build, node: NODE, builtAt: new Date().toISOString() }, null, 2)}\n`);

  log('zipping');
  execFileSync(TAR, ['-a', '-c', '-f', `${NAME}.zip`, NAME], { cwd: RELEASES });
  log(`done: ${path.relative(ROOT, `${OUT}.zip`)} (${Math.round(statSync(`${OUT}.zip`).size / 1048576)} MB, build ${build})`);
}

/** Node.js for Windows, from nodejs.org, checked against its SHA-256 (downloaded once into release/.cache). */
async function node() {
  const file = `node-v${NODE}-win-x64.zip`;
  const cache = path.join(RELEASES, '.cache');
  const zip = path.join(cache, file);
  mkdirSync(cache, { recursive: true });
  const base = `https://nodejs.org/dist/v${NODE}`;
  if (!existsSync(zip)) {
    log(`downloading ${file}`);
    const res = await fetch(`${base}/${file}`);
    if (!res.ok) throw new Error(`${base}/${file}: ${res.status}`);
    writeFileSync(`${zip}.part`, Buffer.from(await res.arrayBuffer()));
    renameSync(`${zip}.part`, zip);
  }
  const sums = await (await fetch(`${base}/SHASUMS256.txt`)).text();
  const expected = sums.split('\n').find((l) => l.endsWith(`  ${file}`))?.split(/\s+/)[0];
  const actual = createHash('sha256').update(readFileSync(zip)).digest('hex');
  if (!expected || expected !== actual) {
    rmSync(zip, { force: true });
    throw new Error(`${file}: its SHA-256 doesn't match nodejs.org's (deleted; run again)`);
  }
  log(`Node.js ${NODE}: checked`);
  const tmp = path.join(RELEASES, '.node.tmp');
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  execFileSync(TAR, ['-x', '-f', zip, '-C', tmp]);
  renameSync(path.join(tmp, `node-v${NODE}-win-x64`), path.join(OUT, 'node'));
  rmSync(tmp, { recursive: true, force: true });
}

/** A short hash of the files a release runs ("Update ready" compares it). */
function buildId(parts) {
  const hash = createHash('sha1');
  for (const part of parts) {
    const files = statSync(part).isFile() ? [part] : readdirSync(part, { recursive: true }).map((f) => path.join(part, String(f))).filter((f) => statSync(f).isFile()).sort();
    for (const f of files) hash.update(path.relative(OUT, f)).update('\0').update(readFileSync(f)).update('\0');
  }
  return hash.digest('hex').slice(0, 12);
}

main().catch((err) => {
  console.error(`release  failed: ${err.message}`);
  process.exitCode = 1;
});
