// Checks the rules of docs/architecture.md that the compiler doesn't: which
// layer may import which, what the UI and the shared package may import, and
// that nothing is left over (exports nobody uses, CSS classes no component
// uses, modules without a comment saying what they are). `npm test` runs it.
// Plain JavaScript without dependencies.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];
const slash = (p) => p.split(path.sep).join('/');
const problem = (file, text) => problems.push(`${slash(path.relative(ROOT, file))}: ${slash(text)}`);

function files(dir, pattern) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      if (name === 'node_modules' || name === 'dist') continue;
      const p = path.join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (pattern.test(name)) out.push(p);
    }
  };
  walk(path.join(ROOT, dir));
  return out;
}

const read = (file) => readFileSync(file, 'utf8');
/** The modules a file imports (relative ones resolved to absolute paths). */
function importsOf(file) {
  const out = [];
  for (const m of read(file).matchAll(/(?:^|\n)\s*(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const spec = m[1] ?? m[2];
    out.push(spec.startsWith('.') ? path.resolve(path.dirname(file), spec) : spec);
  }
  return out;
}

// ── core: layers ─────────────────────────────────────────────────────────

const CORE = path.join(ROOT, 'packages/core/src');
const LAYER = {
  '.': 0,
  config: 1,
  env: 2,
  devices: 3,
  runs: 4,
  checks: 5,
  api: 6,
};
/** Entry points: they wire everything. */
const ENTRY = new Set(['index.ts', 'cleanup.ts']);
const folderOf = (file) => {
  const rel = path.relative(CORE, file).split(path.sep);
  return rel.length === 1 ? '.' : rel[0];
};

for (const file of files('packages/core/src', /\.ts$/)) {
  const rel = path.relative(CORE, file).split(path.sep).join('/');
  if (ENTRY.has(rel)) continue;
  const from = folderOf(file);
  if (!(from in LAYER)) {
    problem(file, `the folder "${from}" has no layer in scripts/check-code.mjs (and docs/architecture.md)`);
    continue;
  }
  for (const target of importsOf(file)) {
    if (!target.startsWith(CORE)) continue;
    const to = folderOf(target);
    if (to === from) continue;
    if (path.relative(CORE, target).split(path.sep).join('/') === 'index.ts') problem(file, 'imports the composition root');
    const a = LAYER[from];
    const b = LAYER[to];
    if (b === undefined) continue;
    if (b > a) problem(file, `${from} (layer ${a}) imports ${to} (layer ${b}): a layer uses only itself and the layers below`);
  }
}

// ── shared: pure, and imports nothing of ours ────────────────────────────

for (const file of files('packages/shared/src', /\.ts$/)) {
  const instrument = file.includes(`${path.sep}instrument${path.sep}`);
  for (const target of importsOf(file)) {
    if (/^@pwt\//.test(target) || /packages[\\/](core|routine)|apps[\\/]ui/.test(target)) problem(file, `shared imports ${target}`);
    if (!instrument && (/^playwright/.test(target) || target.includes(`${path.sep}instrument${path.sep}`))) {
      problem(file, `${target}: only shared/src/instrument may use Playwright (the rest runs in the browser too)`);
    }
  }
}

// ── UI: lib ← components ← views ─────────────────────────────────────────

const UI = path.join(ROOT, 'apps/ui/src');
const VIEWS = path.join(UI, 'views');
for (const file of files('apps/ui/src', /\.(ts|tsx)$/)) {
  for (const target of importsOf(file)) {
    if (target.startsWith('@pwt/shared/instrument')) problem(file, 'the UI imports shared/instrument (it needs Playwright)');
    if (!target.startsWith(UI)) continue;
    const inLib = file.startsWith(path.join(UI, 'lib'));
    const inComponents = file.startsWith(path.join(UI, 'components'));
    const targetIsView = target.startsWith(VIEWS);
    if ((inLib || inComponents) && targetIsView) problem(file, `${inLib ? 'lib' : 'components'} imports a view (${path.relative(UI, target)})`);
    if (inLib && target.startsWith(path.join(UI, 'components'))) problem(file, `lib imports a component (${path.relative(UI, target)})`);
    if (file.startsWith(VIEWS) && targetIsView) {
      const ownFolder = path.dirname(file);
      if (ownFolder === VIEWS || path.dirname(target) !== ownFolder) problem(file, `a view imports another view (${path.relative(UI, target)}); shared pieces belong in components/ or lib/`);
    }
  }
}

// ── nothing left over ────────────────────────────────────────────────────

const sources = [
  ...files('packages', /\.(ts|tsx)$/),
  ...files('apps/ui/src', /\.(ts|tsx)$/),
  ...files('scripts', /\.mjs$/),
  ...files('tests', /\.ts$/),
  ...files('examples', /\.(m?js)$/),
];
const texts = new Map(sources.map((f) => [f, read(f)]));
const isSource = (f) => /[\\/](src|scripts)[\\/]/.test(f) && !/[\\/]test[\\/]/.test(f);

// Exports nothing uses; and functions or constants exported though only their
// own file uses them (types may stay exported: they describe exported signatures).
/** Modules whose exports are a package's API by design. */
const PUBLIC_API = new Set(['packages/shared/src/config.ts']);
for (const [file, text] of texts) {
  if (!isSource(file) || !/\.(ts|tsx)$/.test(file)) continue;
  for (const m of text.matchAll(/^export (async )?(function|const|class|interface|type|enum) (\w+)/gm)) {
    const name = m[3];
    const word = new RegExp(`\\b${name}\\b`);
    const own = (text.match(new RegExp(`\\b${name}\\b`, 'g')) ?? []).length;
    const elsewhere = [...texts].some(([f, t]) => f !== file && word.test(t));
    if (own <= 1 && !elsewhere) problem(file, `export ${name} is never used`);
    else if (!elsewhere && (m[2] === 'function' || m[2] === 'const') && !PUBLIC_API.has(slash(path.relative(ROOT, file)))) {
      problem(file, `${name} is only used in this file: it needn't be exported`);
    }
  }
}

// CSS classes no component uses (literally, or built from a prefix like `tone-${…}`).
const uiCode = files('apps/ui/src', /\.(ts|tsx)$/).map(read).join('\n') + read(path.join(ROOT, 'apps/ui/index.html'));
const prefixes = [...uiCode.matchAll(/([a-z][\w-]*-)\$\{/g)].map((m) => m[1]);
for (const file of files('apps/ui/src/styles', /\.css$/)) {
  const css = read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\([^)]*\)/g, '');
  const seen = new Set();
  for (const m of css.matchAll(/\.([a-zA-Z][\w-]*)/g)) {
    const cls = m[1];
    if (seen.has(cls)) continue;
    seen.add(cls);
    const literal = new RegExp(`(?<![\\w-])${cls.replace(/-/g, '\\-')}(?![\\w-])`).test(uiCode);
    if (!literal && !prefixes.some((p) => cls.startsWith(p))) problem(file, `.${cls} is used by no component`);
  }
}

// Every module says what it is for.
for (const [file, text] of texts) {
  if (!isSource(file)) continue;
  if (!/^(\/\/|\/\*)/.test(text)) problem(file, 'starts without a comment saying what the module is for');
}

if (problems.length) {
  console.error(`✖ ${problems.length} code rule${problems.length === 1 ? '' : 's'} broken (docs/architecture.md):\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log('✔ architecture and leftovers: all good');
