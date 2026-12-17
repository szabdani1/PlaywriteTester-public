// Routines: recorded flows, the secrets their steps use, the archive.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { FlowSchema, StoredSecretNameSchema, type RecordedCalls, type StepRequest } from '@pwt/shared';
import type { FastifyInstance } from 'fastify';
import { stringify as stringifyYaml } from 'yaml';
import { z } from 'zod';
import { archiveCheck, archiveRoutine, callsFileOf, deleteArchived, restoreArchived } from '../../config/archive.ts';
import { ensureCheckFiles } from '../../config/workspace.ts';
import { BadRequestError, NotFoundError } from '../../errors.ts';
import type { ApiDeps } from '../deps.ts';
import { Bodies, parse } from '../validate.ts';

export function routineRoutes(app: FastifyInstance, deps: ApiDeps) {
  const { secrets } = deps;
  // ── flows (recorded routines in workspace/flows) ─────────────────────────

  app.get<{ Params: { id: string } }>('/api/flows/:id', async (req) => {
    const entry = deps.workspace().flows.get(req.params.id);
    if (!entry) throw new NotFoundError(`no flow "${req.params.id}"`);
    return entry.flow;
  });

  /** What each of its requests sent and got when it was last recorded or replayed (RecordedCalls). */
  app.get<{ Params: { id: string } }>('/api/flows/:id/calls', async (req) => {
    const entry = deps.workspace().flows.get(req.params.id);
    if (!entry) throw new NotFoundError(`no flow "${req.params.id}"`);
    return readCalls(entry.file);
  });

  app.put<{ Params: { id: string }; Body: unknown }>('/api/flows/:id', async (req) => {
    // With `recorded`: what its requests sent and got in the recorder (kept next to it, secrets replaced).
    const recorded = (req.body as { recorded?: RecordedCalls } | null)?.recorded;
    const parsed = FlowSchema.safeParse(req.body);
    if (!parsed.success) throw new BadRequestError(z.prettifyError(parsed.error));
    const flow = parsed.data;
    if (flow.id !== req.params.id) throw new BadRequestError('flow id does not match the URL');
    const dir = path.join(deps.workspace().root, 'flows');
    mkdirSync(dir, { recursive: true });
    // An existing flow keeps its file (it may have a different name); new ones get <id>.yaml.
    const file = deps.workspace().flows.get(flow.id)?.file ?? path.join(dir, `${flow.id}.yaml`);
    const header = '# Recorded routine. Edit in PlaywriteTester (Routines → Edit) or by hand.\n';
    writeFileSync(file, header + stringifyYaml(flow, { lineWidth: 0 }));
    // The calls of the requests its steps make: the ones seen now, else as they were.
    const made = new Set([...flow.steps, ...(flow.variants ?? []).flatMap((v) => v.expect)].flatMap((s) => s.calls ?? []));
    const calls: RecordedCalls = {};
    const before = readCalls(file);
    for (const key of made) {
      const call = recorded && typeof recorded === 'object' && recorded[key] ? cleanCall(recorded[key], (t) => secrets.redact(t)) : before[key];
      if (call) calls[key] = call;
    }
    const callsFile = callsFileOf(file);
    if (Object.keys(calls).length) {
      writeFileSync(`${callsFile}.tmp`, JSON.stringify(calls, null, 2) + '\n');
      renameSync(`${callsFile}.tmp`, callsFile);
    } else rmSync(callsFile, { force: true });
    await deps.reloadWorkspace();
    return flow;
  });

  app.delete<{ Params: { id: string } }>('/api/flows/:id', async (req) => {
    const entry = deps.workspace().flows.get(req.params.id);
    if (!entry) throw new NotFoundError(`no flow "${req.params.id}"`);
    rmSync(entry.file);
    rmSync(callsFileOf(entry.file), { force: true });
    await deps.reloadWorkspace();
    return { ok: true };
  });

  // ── secrets (values for flows' secret steps; never sent back to the UI) ──

  app.get('/api/secrets', async () => secrets.list());

  /** Stores a value under a new name derived from the hint (e.g. "password", "password-2"). */
  app.post<{ Body: { hint: string; value: string } }>('/api/secrets', async (req) => {
    const body = parse(Bodies.createSecret, req.body);
    const name = secrets.nameFor(body.hint ?? 'secret', body.value);
    secrets.set(name, body.value);
    return { name };
  });

  app.put<{ Params: { name: string }; Body: { value: string } }>('/api/secrets/:name', async (req) => {
    const name = StoredSecretNameSchema.safeParse(req.params.name);
    if (!name.success) throw new BadRequestError(z.prettifyError(name.error));
    secrets.set(name.data, parse(Bodies.setSecret, req.body).value);
    return { name: name.data };
  });

  // ── archive (hide routines and checks without losing them) ───────────────

  app.post<{ Body: { id: string } }>('/api/routines/archive', async (req) => {
    const item = archiveRoutine(deps.workspace(), parse(Bodies.archiveRoutine, req.body).id);
    await deps.reloadWorkspace();
    return item;
  });

  app.post<{ Params: { id: string } }>('/api/checks/:id/archive', async (req) => {
    const item = archiveCheck(deps.workspace(), req.params.id);
    await deps.reloadWorkspace();
    return item;
  });

  app.post<{ Body: { path: string } }>('/api/archive/restore', async (req) => {
    const archivedPath = parse(Bodies.archivePath, req.body).path;
    if (archivedPath.startsWith('plans/')) ensureCheckFiles(deps.workspace());
    const item = restoreArchived(deps.workspace(), archivedPath);
    await deps.reloadWorkspace();
    return item;
  });

  /** Permanent. */
  app.post<{ Body: { path: string } }>('/api/archive/delete', async (req) => {
    deleteArchived(deps.workspace().root, parse(Bodies.archivePath, req.body).path);
    await deps.reloadWorkspace();
    return { ok: true };
  });
}

function readCalls(flowFile: string): RecordedCalls {
  const file = callsFileOf(flowFile);
  if (!existsSync(file)) return {};
  try {
    const data = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    return data && typeof data === 'object' && !Array.isArray(data) ? (data as RecordedCalls) : {};
  } catch {
    return {};
  }
}

/** Fields whose values are sign-ins, never kept: a token in an answer, a password sent. */
const SECRET_FIELD = /token|password|secret|passwd|otp|^code$/i;
const SECRET_HEADER = /^(set-cookie|authorization|cookie)$/i;

/** A recorded call to keep: known fields only, text cut to 8 KB, secret values and sign-in fields replaced. */
function cleanCall(call: StepRequest, redact: (text: string) => string): StepRequest | undefined {
  if (!call || typeof call.key !== 'string') return undefined;
  const text = (t: unknown) => (typeof t === 'string' ? redact(hideFields(t)).slice(0, 8_000) : undefined);
  const headers = call.headers && typeof call.headers === 'object' ? Object.fromEntries(Object.entries(call.headers).filter(([k, v]) => typeof v === 'string' && !SECRET_HEADER.test(k)).map(([k, v]) => [k, redact(v)])) : undefined;
  const out: StepRequest = { key: call.key, count: Number(call.count) || 1 };
  if (typeof call.url === 'string') out.url = redact(call.url);
  if (typeof call.status === 'number') out.status = call.status;
  if (call.failed) out.failed = true;
  if (text(call.requestBody) !== undefined) out.requestBody = text(call.requestBody);
  if (headers && Object.keys(headers).length) out.headers = headers;
  if (text(call.body) !== undefined) out.body = text(call.body);
  if (typeof call.contentType === 'string') out.contentType = call.contentType;
  return out;
}

/** JSON with its sign-in fields' values replaced; other text as it is. */
function hideFields(text: string): string {
  try {
    return JSON.stringify(
      JSON.parse(text),
      (k, v) => (SECRET_FIELD.test(k) && (typeof v === 'string' || typeof v === 'number') ? '•••' : v),
      2,
    );
  } catch {
    return text;
  }
}
