// The environment (start, stop, reset data) and the daemon's logs.
import type { ActivateEnvRequest } from '@pwt/shared';
import type { FastifyInstance } from 'fastify';
import type { ApiDeps } from '../deps.ts';
import { Bodies, parse } from '../validate.ts';

export function environmentRoutes(app: FastifyInstance, deps: ApiDeps) {
  const { logs, orchestrator } = deps;
  // ── environment ──────────────────────────────────────────────────────────

  app.get('/api/env', async () => orchestrator.getState());

  app.post<{ Params: { id: string }; Body: ActivateEnvRequest | undefined }>(
    '/api/env/:id/activate',
    async (req, reply) => {
      orchestrator.activate(req.params.id, parse(Bodies.activate, req.body).branches);
      reply.status(202);
      return orchestrator.getState();
    },
  );

  app.post('/api/env/stop', async () => {
    await orchestrator.stop();
    return orchestrator.getState();
  });

  app.post('/api/env/reset', async () => {
    await orchestrator.reset();
    return orchestrator.getState();
  });

  // ── logs ─────────────────────────────────────────────────────────────────

  app.get<{ Querystring: { limit?: string } }>('/api/logs', async (req) =>
    logs.recent(Number(req.query.limit ?? 1000)),
  );
  app.delete('/api/logs', async () => {
    logs.clear();
    return { ok: true };
  });
}
