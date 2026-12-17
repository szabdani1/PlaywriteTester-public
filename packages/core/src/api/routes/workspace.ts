// The workspace: the picked app's snapshot, reloading it; the apps, and picking one.
import type { WorkspaceSnapshot } from '@pwt/shared';
import type { FastifyInstance } from 'fastify';
import type { ApiDeps } from '../deps.ts';
import { Bodies, parse } from '../validate.ts';

export function workspaceRoutes(app: FastifyInstance, deps: ApiDeps) {
  const snapshot = (): WorkspaceSnapshot => ({ ...deps.workspace().snapshot(), apps: deps.apps.list() });

  // ── workspace ────────────────────────────────────────────────────────────

  app.get('/api/workspace', async () => snapshot());

  app.post('/api/workspace/reload', async () => {
    await deps.reloadWorkspace();
    return snapshot();
  });

  // ── apps ─────────────────────────────────────────────────────────────────

  /** A new app, picked right away. */
  app.post('/api/apps', async (req, reply) => {
    const made = deps.apps.create(parse(Bodies.app, req.body).name);
    await deps.useApp(made.id);
    reply.status(201);
    return snapshot();
  });

  /** Picks an app: the running site stops (it's the other app's). */
  app.post<{ Params: { id: string } }>('/api/apps/:id/use', async (req) => {
    await deps.useApp(req.params.id);
    return snapshot();
  });
}
