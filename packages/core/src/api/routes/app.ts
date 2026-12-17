// The app itself: health, which build runs, quit and restart.
import type { FastifyInstance } from 'fastify';
import { VERSION } from '../../app.ts';
import { ConflictError } from '../../errors.ts';
import type { ApiDeps } from '../deps.ts';

export function appRoutes(app: FastifyInstance, deps: ApiDeps) {
  app.get('/api/health', async () => ({ ok: true, version: VERSION, build: deps.app.build }));

  // ── the app itself ───────────────────────────────────────────────────────

  app.get('/api/app', async () => deps.app.info());

  /** Stops the environment, live browsers and runs, then exits. */
  app.post('/api/app/quit', async () => {
    setImmediate(() => deps.quit('quit from the app', false));
    return { ok: true };
  });

  /** Quits and comes back (the launcher starts it again, with the code on disk now). */
  app.post('/api/app/restart', async () => {
    if (!deps.app.restartable) {
      throw new ConflictError('this PlaywriteTester was started from a terminal: stop it there (Ctrl+C) and start it again');
    }
    setImmediate(() => deps.quit('restart', true));
    return { ok: true };
  });
}
