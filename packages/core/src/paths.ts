// Where things are: the workspace, the app's data, the built UI, the app's own
// packages. Two layouts: a clone of the repository (development: everything in
// it), and a release (npm run release: the unzipped folder holds only the app;
// data and the workspace live in the user's folders, so a new version is a new
// folder).
import { existsSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The repository's root, or the release's folder: three up from this file and from the bundle (app/dist/core/). */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
/** A release has its release.json. */
const release = existsSync(path.join(root, 'release.json'));

/** The repository's or the release's folder (before any paths are resolved: the version needs it). */
export const appRoot = () => root;

export interface Paths {
  /** The repository (development) or the release's folder. */
  repoRoot: string;
  /** Running from a release (no sources). */
  release: boolean;
  /** User configuration: projects, sites, sizes, accounts, routines, test plans. */
  workspace: string;
  /** A new workspace's files (a release's templates), copied when the workspace doesn't exist yet. */
  templates?: string;
  /** Tool-owned state: checkouts, artifacts, runtime bookkeeping. Safe to delete. */
  data: string;
  checkouts: string;
  run: string;
  uiDist: string;
  /** The packages routines import (@pwt/routine): their workers get it as NODE_PATH, wherever the workspace is. */
  modules: string;
}

export function resolvePaths(): Paths {
  const data = path.resolve(process.env.PWT_DATA ?? (release ? path.join(userDataRoot(), 'data') : path.join(root, '.pwt')));
  const defaultWorkspace = release ? path.join(os.homedir(), 'Documents', 'PlaywriteTester', 'workspace') : path.join(root, 'workspace');
  const templates = path.join(root, 'app', 'templates', 'workspace');
  const paths: Paths = {
    repoRoot: root,
    release,
    workspace: path.resolve(process.env.PWT_WORKSPACE ?? defaultWorkspace),
    ...(release && existsSync(templates) ? { templates } : {}),
    data,
    checkouts: path.join(data, 'checkouts'),
    run: path.join(data, 'run'),
    uiDist: release ? path.join(root, 'app', 'ui') : path.join(root, 'apps/ui/dist'),
    modules: release ? path.join(root, 'app', 'node_modules') : path.join(root, 'node_modules'),
  };
  for (const dir of [paths.data, paths.checkouts, paths.run]) mkdirSync(dir, { recursive: true });
  return paths;
}

/** The user's folder for the app's own files: %LOCALAPPDATA%\PlaywriteTester (the Android tools live there too). */
function userDataRoot(): string {
  return process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'PlaywriteTester')
    : path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), '.local', 'share'), 'PlaywriteTester');
}
