// Test plans: the check files (plans/<id>.yaml) and their runs.
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CheckSchema, type CreateCheckRunRequest } from '@pwt/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { checkFileText, ensureCheckFiles } from '../../config/workspace.ts';
import { BadRequestError, NotFoundError } from '../../errors.ts';
import type { ApiDeps } from '../deps.ts';
import { Bodies, parse } from '../validate.ts';

export function checkRoutes(app: FastifyInstance, deps: ApiDeps) {
  const { checks } = deps;

  /** Saves a test plan to workspace/plans/<id>.yaml. */
  app.put<{ Params: { id: string }; Body: unknown }>('/api/checks/:id', async (req) => {
    const parsed = CheckSchema.safeParse(req.body);
    if (!parsed.success) throw new BadRequestError(z.prettifyError(parsed.error));
    if (parsed.data.id !== req.params.id) throw new BadRequestError('check id does not match the URL');
    const ws = deps.workspace();
    ensureCheckFiles(ws);
    const file = ws.checkFiles.get(req.params.id) ?? path.join(ws.root, 'plans', `${req.params.id}.yaml`);
    // What was sent, not the defaults filled in: the file stays short.
    writeFileSync(file, checkFileText(req.body as object));
    await deps.reloadWorkspace();
    return parsed.data;
  });

  app.delete<{ Params: { id: string } }>('/api/checks/:id', async (req) => {
    // The id names a file in checks/: only a real id, never a path.
    if (!CheckSchema.shape.id.safeParse(req.params.id).success) throw new NotFoundError(`no check "${req.params.id}"`);
    const ws = deps.workspace();
    ensureCheckFiles(ws);
    const file = ws.checkFiles.get(req.params.id) ?? path.join(ws.root, 'plans', `${req.params.id}.yaml`);
    if (!existsSync(file)) throw new NotFoundError(`no check "${req.params.id}"`);
    rmSync(file);
    await deps.reloadWorkspace();
    return { ok: true };
  });

  /** Runs a saved test plan ({ checkId }) or a one-off one ({ check }). */
  app.post<{ Body: CreateCheckRunRequest }>('/api/check-runs', async (req, reply) => {
    const record = await checks.create(parse(Bodies.createCheckRun, req.body) as CreateCheckRunRequest);
    reply.status(201);
    return record;
  });

  app.get<{ Querystring: { limit?: string } }>('/api/check-runs', async (req) => {
    const limit = Number(req.query.limit);
    return checks.list(Number.isFinite(limit) && limit > 0 ? limit : undefined);
  });

  app.get<{ Params: { id: string } }>('/api/check-runs/:id', async (req) => checks.get(req.params.id));

  /** The runs a test run made (only its own: a results page doesn't load every run there is). */
  app.get<{ Params: { id: string } }>('/api/check-runs/:id/runs', async (req) =>
    checks.get(req.params.id).items.flatMap((i) => {
      if (!i.runId) return [];
      try {
        return [deps.runs.get(i.runId)];
      } catch {
        return []; // deleted
      }
    }),
  );

  app.post<{ Params: { id: string } }>('/api/check-runs/:id/cancel', async (req) => {
    checks.cancel(req.params.id);
    return checks.get(req.params.id);
  });

  /** ?runs=1 also deletes the runs the test plan made. */
  app.delete<{ Params: { id: string }; Querystring: { runs?: string } }>('/api/check-runs/:id', async (req) => {
    checks.delete(req.params.id, req.query.runs === '1' || req.query.runs === 'true');
    return { ok: true };
  });
}
