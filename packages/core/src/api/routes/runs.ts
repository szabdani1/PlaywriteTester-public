// Routine runs: start, follow, cancel, their files and Path.
import { createReadStream } from 'node:fs';
import path from 'node:path';
import type { CreateRunRequest, RunReportEvent } from '@pwt/shared';
import type { FastifyInstance } from 'fastify';
import type { ApiDeps } from '../deps.ts';
import { Bodies, parse } from '../validate.ts';

export function runRoutes(app: FastifyInstance, deps: ApiDeps) {
  const { runs } = deps;
  // ── routine runs ─────────────────────────────────────────────────────────

  app.get('/api/runs', async () => runs.list());

  app.get<{ Params: { id: string } }>('/api/runs/:id', async (req) => runs.get(req.params.id));

  // ── a test run's shared sign-ins (asked by the runs' test workers) ─────

  /** The run types the account's 2FA code ({ session: null }), or gets the session of the run that did. */
  app.post<{ Body: { scope: string; account: string; runId: string } }>('/api/session-share/claim', async (req) => {
    const { scope, account, runId } = parse(Bodies.shareClaim, req.body);
    return { session: (await runs.shared.claim(scope, account, runId)) ?? null };
  });

  /** The run that typed the code: its signed-in session, for the others. */
  app.post<{ Body: unknown }>('/api/session-share/save', { bodyLimit: 16 * 1024 * 1024 }, async (req) => {
    const body = parse(Bodies.shareSave, req.body);
    runs.shared.save(body.scope, body.account, body.runId, { state: body.state as never, sessionStorage: body.sessionStorage, url: body.url }, body.expiresAt);
    return { ok: true };
  });

  /** A run's page didn't take the shared session: the rest of the test run signs in for real. */
  app.post<{ Body: unknown }>('/api/session-share/refuse', async (req) => {
    const body = parse(Bodies.shareRefuse, req.body);
    runs.shared.refuse(body.scope, body.account);
    return { ok: true };
  });

  app.post<{ Body: CreateRunRequest }>('/api/runs', async (req, reply) => {
    const run = await runs.create(parse(Bodies.createRun, req.body));
    reply.status(201);
    return run;
  });

  app.delete<{ Params: { id: string } }>('/api/runs/:id', async (req) => {
    runs.delete(req.params.id);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/runs/:id/cancel', async (req) => {
    await runs.cancel(req.params.id);
    return runs.get(req.params.id);
  });

  /** Called by the reporter inside the Playwright Test process. */
  app.post<{ Params: { id: string }; Body: RunReportEvent }>('/api/runs/:id/report', async (req) => {
    runs.report(req.params.id, req.body);
    return { ok: true };
  });

  app.get<{ Params: { id: string; '*': string } }>('/api/runs/:id/files/*', async (req, reply) => {
    const file = runs.resolveFile(req.params.id, req.params['*']);
    const types: Record<string, string> = { '.png': 'image/png', '.jpeg': 'image/jpeg', '.zip': 'application/zip' };
    reply.type(types[path.extname(file)] ?? 'application/octet-stream');
    return reply.send(createReadStream(file));
  });

  app.get<{ Params: { id: string }; Querystring: { device: string; test: string } }>('/api/runs/:id/path', async (req) =>
    runs.path(req.params.id, req.query.device, req.query.test),
  );
}
