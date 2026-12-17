// Archiving: routines and checks move to workspace/archive/, where the loader
// doesn't look, so they disappear from the app and can't run, but nothing is
// lost and they can be restored. Deleting from the archive is permanent.
//
//   workspace/archive/flows/<file>.yaml          recorded routines (and their <file>.calls.json)
//   workspace/archive/routines/<path>.spec.ts    code routines (helpers stay put)
//   workspace/archive/plans/<file>.yaml          test plans
//
// Archiving something whose file name is already in the archive adds "~2", "~3"
// to the archived copy's name; restoring removes it again.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs';
import path from 'node:path';
import type { ArchivedItem } from '@pwt/shared';
import { parse as parseYaml } from 'yaml';
import type { Workspace } from './workspace.ts';
import { ConflictError, NotFoundError } from '../errors.ts';

const FOLDERS = { flow: 'flows', spec: 'routines', check: 'plans' } as const;
type Kind = keyof typeof FOLDERS;

const archiveRoot = (workspaceRoot: string) => path.join(workspaceRoot, 'archive');

/** A recorded routine's requests as they were recorded (RecordedCalls): next to its file. */
export const callsFileOf = (flowFile: string) => flowFile.replace(/\.ya?ml$/i, '') + '.calls.json';

/** Moves a file, and a recorded routine's calls with it. */
function moveWith(kind: Kind, from: string, to: string) {
  renameSync(from, to);
  if (kind === 'flow' && existsSync(callsFileOf(from))) renameSync(callsFileOf(from), callsFileOf(to));
}

/** Everything in the archive, newest first. */
export function listArchived(workspaceRoot: string): ArchivedItem[] {
  const root = archiveRoot(workspaceRoot);
  const items: ArchivedItem[] = [];
  for (const kind of Object.keys(FOLDERS) as Kind[]) {
    const dir = path.join(root, FOLDERS[kind]);
    if (!existsSync(dir)) continue;
    const files = readdirSync(dir, { recursive: kind === 'spec', encoding: 'utf8' }).filter((f) =>
      kind === 'spec' ? /\.spec\.(ts|js|mjs)$/.test(f) : /\.ya?ml$/.test(f),
    );
    for (const rel of files) {
      const file = path.join(dir, rel);
      items.push({ kind, ...describe(kind, file, rel), path: `${FOLDERS[kind]}/${rel.replace(/\\/g, '/')}`, archivedAt: statSync(file).mtimeMs });
    }
  }
  return items.sort((a, b) => b.archivedAt - a.archivedAt);
}

/** Moves a routine (recorded or code) to the archive. */
export function archiveRoutine(ws: Workspace, routineId: string): ArchivedItem {
  const routine = ws.routines.find((r) => r.id === routineId);
  if (!routine) throw new NotFoundError(`unknown routine "${routineId}"`);
  const kind: Kind = routine.kind === 'flow' ? 'flow' : 'spec';
  return move(ws.root, kind, routine.file);
}

export function archiveCheck(ws: Workspace, checkId: string): ArchivedItem {
  const file = ws.checkFiles.get(checkId);
  if (!file) throw new NotFoundError(`unknown check "${checkId}"`);
  return move(ws.root, 'check', file);
}

/** Moves an archived item back where it came from. Returns what it is again. */
export function restoreArchived(ws: Workspace, archivedPath: string): ArchivedItem {
  const { kind, file, rel } = resolveArchived(ws.root, archivedPath);
  const item = { kind, ...describe(kind, file, rel), path: archivedPath, archivedAt: statSync(file).mtimeMs };
  const taken =
    kind === 'flow' ? ws.flows.has(item.id.replace(/^flow\//, '')) : kind === 'check' ? ws.checkFiles.has(item.id) : ws.routines.some((r) => r.id === item.id);
  const target = path.join(ws.root, FOLDERS[kind], originalName(rel));
  if (taken || existsSync(target)) {
    throw new ConflictError(`${kind === 'check' ? 'A check' : 'A routine'} with the id "${item.id}" already exists. Archive or rename it first.`);
  }
  mkdirSync(path.dirname(target), { recursive: true });
  moveWith(kind, file, target);
  return item;
}

export function deleteArchived(workspaceRoot: string, archivedPath: string) {
  const { kind, file } = resolveArchived(workspaceRoot, archivedPath);
  rmSync(file);
  if (kind === 'flow') rmSync(callsFileOf(file), { force: true });
}

// ── internals ──────────────────────────────────────────────────────────────

function move(workspaceRoot: string, kind: Kind, file: string): ArchivedItem {
  const home = path.join(workspaceRoot, FOLDERS[kind]);
  const rel = path.relative(home, file);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new ConflictError(`${file} is outside ${home}`);
  const dir = path.join(archiveRoot(workspaceRoot), FOLDERS[kind]);
  let dest = path.join(dir, rel);
  for (let n = 2; existsSync(dest); n++) dest = path.join(dir, withSuffix(rel, n));
  mkdirSync(path.dirname(dest), { recursive: true });
  moveWith(kind, file, dest);
  // The archive lists by modification time: make it the archiving time.
  const now = new Date();
  utimesSync(dest, now, now);
  const destRel = path.relative(dir, dest);
  return { kind, ...describe(kind, dest, destRel), path: `${FOLDERS[kind]}/${destRel.replace(/\\/g, '/')}`, archivedAt: now.getTime() };
}

/** "shop/checkout.spec.ts" + 2 → "shop/checkout~2.spec.ts" */
function withSuffix(rel: string, n: number): string {
  const base = path.basename(rel);
  const dot = base.search(/\.(spec\.)?[a-z]+$/i);
  return path.join(path.dirname(rel), `${base.slice(0, dot)}~${n}${base.slice(dot)}`);
}

function originalName(rel: string): string {
  return path.join(path.dirname(rel), path.basename(rel).replace(/~\d+(?=\.)/, ''));
}

function describe(kind: Kind, file: string, rel: string): { id: string; name: string } {
  if (kind === 'spec') {
    const id = originalName(rel).replace(/\\/g, '/').replace(/\.spec\.(ts|js|mjs)$/, '');
    const name = path
      .basename(id)
      .replace(/[-_.]+/g, ' ')
      .replace(/^\w/, (c) => c.toUpperCase());
    return { id, name };
  }
  let data: { id?: unknown; name?: unknown } = {};
  try {
    data = parseYaml(readFileSync(file, 'utf8')) ?? {};
  } catch {
    /* unreadable: fall back to the file name */
  }
  const stem = path.basename(originalName(rel)).replace(/\.ya?ml$/, '');
  const id = typeof data.id === 'string' ? data.id : stem;
  return { id: kind === 'flow' ? `flow/${id}` : id, name: typeof data.name === 'string' ? data.name : stem };
}

function resolveArchived(workspaceRoot: string, archivedPath: string): { kind: Kind; file: string; rel: string } {
  const root = archiveRoot(workspaceRoot);
  const file = path.resolve(root, archivedPath);
  if (!file.startsWith(root + path.sep) || !existsSync(file)) throw new NotFoundError(`nothing archived at "${archivedPath}"`);
  const [folder, ...rest] = path.relative(root, file).split(path.sep);
  const kind = (Object.keys(FOLDERS) as Kind[]).find((k) => FOLDERS[k] === folder);
  if (!kind || rest.length === 0) throw new NotFoundError(`nothing archived at "${archivedPath}"`);
  return { kind, file, rel: rest.join(path.sep) };
}
