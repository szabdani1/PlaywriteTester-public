// The app itself: which build of the code runs, whether the files on disk were
// updated since (then the app offers a restart), and the copy of the UI it
// serves, taken at start, so rebuilding the UI never changes the page under a
// running daemon (a new page asking an old daemon for things it doesn't know).
import { createHash } from 'node:crypto';
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import type { AppInfo } from '@pwt/shared';
import { appRoot, type Paths } from './paths.ts';

/** PlaywriteTester's version: the release's (release.json), or the repository's (package.json). */
export const VERSION = readVersion();

/** What the daemon runs: its sources, the UI it serves, the installed packages. */
const PARTS = ['packages/core/src', 'packages/shared/src', 'packages/routine/src', 'apps/ui/dist', 'package-lock.json'];
/** How long a check of the files on disk counts. */
const CHECK_MS = 10_000;

export class AppState {
  readonly startedAt = Date.now();
  readonly build: string;
  /** The UI files served (a copy of apps/ui/dist), if it was built. */
  readonly uiDir: string | undefined;
  private checked?: { at: number; build: string };

  constructor(
    private paths: Paths,
    private version: string,
    /** Started by the launcher, which starts it again after a restart. */
    readonly restartable: boolean,
  ) {
    this.build = buildId(paths);
    this.uiDir = snapshotUi(paths);
  }

  /** The code on disk differs from what runs (an update, a rebuild). */
  outdated(): boolean {
    const now = Date.now();
    if (!this.checked || now - this.checked.at > CHECK_MS) this.checked = { at: now, build: buildId(this.paths) };
    return this.checked.build !== this.build;
  }

  info(): AppInfo {
    return {
      version: this.version,
      build: this.build,
      pid: process.pid,
      startedAt: this.startedAt,
      outdated: this.outdated(),
      restartable: this.restartable,
    };
  }
}

function readVersion(): string {
  for (const file of ['release.json', 'package.json']) {
    try {
      const version = (JSON.parse(readFileSync(path.join(appRoot(), file), 'utf8')) as { version?: string }).version;
      if (version) return version;
    } catch {
      /* not this one */
    }
  }
  return '0.0.0';
}

/**
 * Which build runs: a release's (release.json, made with it), or a hash of the
 * files the daemon runs in a clone. PWT_BUILD_EXTRA names one more file (tests
 * change it to stand for an update).
 */
function buildId(paths: Paths): string {
  if (paths.release) {
    try {
      return String((JSON.parse(readFileSync(path.join(paths.repoRoot, 'release.json'), 'utf8')) as { build?: string }).build);
    } catch {
      return 'unknown';
    }
  }
  const root = paths.repoRoot;
  const hash = createHash('sha1');
  const extra = process.env.PWT_BUILD_EXTRA;
  for (const part of [...PARTS.map((p) => path.join(root, p)), ...(extra ? [path.resolve(extra)] : [])]) {
    for (const file of filesOf(part)) {
      hash.update(path.relative(root, file));
      hash.update('\0');
      hash.update(readFileSync(file));
      hash.update('\0');
    }
  }
  return hash.digest('hex').slice(0, 12);
}

function filesOf(p: string): string[] {
  if (!existsSync(p)) return [];
  if (statSync(p).isFile()) return [p];
  return readdirSync(p, { recursive: true })
    .map((f) => path.join(p, String(f)))
    .filter((f) => statSync(f).isFile())
    .sort();
}

/** Copies the built UI to .pwt/run/ui/, which this daemon serves until it stops. */
function snapshotUi(paths: Paths): string | undefined {
  if (!existsSync(path.join(paths.uiDist, 'index.html'))) return undefined;
  const dir = path.join(paths.run, 'ui');
  rmSync(dir, { recursive: true, force: true });
  cpSync(paths.uiDist, dir, { recursive: true });
  return dir;
}
