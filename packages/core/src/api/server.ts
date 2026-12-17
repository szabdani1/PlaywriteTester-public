// The daemon's HTTP and WebSocket API: plugins, error answers, the routes of
// each feature (routes/), the event socket the UI listens on, and the UI files.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import type { ServerEvent } from '@pwt/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import { VERSION } from '../app.ts';
import type { ApiDeps } from './deps.ts';
import { appRoutes } from './routes/app.ts';
import { checkRoutes } from './routes/checks.ts';
import { environmentRoutes } from './routes/environment.ts';
import { liveRoutes } from './routes/live.ts';
import { projectRoutes } from './routes/project.ts';
import { routineRoutes } from './routes/routines.ts';
import { accessibilityRoutes } from './routes/accessibility.ts';
import { androidRoutes } from './routes/android.ts';
import { runRoutes } from './routes/runs.ts';
import { workspaceRoutes } from './routes/workspace.ts';

export type { ApiDeps } from './deps.ts';

const require = createRequire(import.meta.url);
/** Playwright's own trace viewer, served as static files and embedded in the UI. */
const TRACE_VIEWER = path.join(path.dirname(require.resolve('playwright-core/package.json')), 'lib/vite/traceViewer');

export async function createServer(deps: ApiDeps): Promise<FastifyInstance> {
  const { bus, logs, runs, hub } = deps;
  const app = Fastify({ logger: false });
  // Only this computer's own programs and PlaywriteTester's own pages: the API
  // starts processes and changes files, so another website open in the browser
  // must not reach it (a form, a fetch, a WebSocket, or DNS rebinding). First,
  // so it covers every route, the plugins' too.
  app.addHook('onRequest', async (req, reply) => {
    const why = refusal(req.headers.host, req.headers.origin, req.socket.localPort);
    if (!why) return;
    logs.write('core', 'warn', `refused ${req.method} ${req.url.split('?')[0]}: ${why}`);
    return reply.status(403).send({ error: why });
  });
  await app.register(fastifyWebsocket);
  if (existsSync(TRACE_VIEWER)) {
    // Loads traces from ?trace=<url>, e.g. /api/runs/:id/files/…/trace.zip (same origin).
    await app.register(fastifyStatic, { root: TRACE_VIEWER, prefix: '/trace-viewer/', decorateReply: false });
  }

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    // Our errors (errors.ts) and Fastify's carry their status; anything else is a bug: 500.
    const status = err.statusCode ?? 500;
    if (status >= 500) logs.write('core', 'error', `API error: ${err.message}`);
    reply.status(status).send({ error: err.message });
  });

  appRoutes(app, deps);
  workspaceRoutes(app, deps);
  projectRoutes(app, deps);
  environmentRoutes(app, deps);
  liveRoutes(app, deps);
  routineRoutes(app, deps);
  checkRoutes(app, deps);
  runRoutes(app, deps);
  accessibilityRoutes(app, deps);
  androidRoutes(app, deps);

  // ── websockets ───────────────────────────────────────────────────────────

  let clients = 0;
  app.get('/ws', { websocket: true }, (socket) => {
    const send = (event: ServerEvent) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event));
    };
    send({ type: 'hello', version: VERSION, build: deps.app.build });
    const unsubscribe = bus.subscribe(send);
    deps.onClients?.(++clients);
    socket.on('close', () => {
      unsubscribe();
      deps.onClients?.(--clients);
    });
  });

  /** UI viewers of a live screen: a session (interactive) or a run device (view-only). */
  app.get<{ Params: { key: string } }>('/ws/screen/:key', { websocket: true }, (socket, req) => {
    hub.attach(req.params.key, socket);
  });

  /** Frames + console from a Playwright Test worker. */
  app.get<{ Params: { id: string }; Querystring: { device?: string } }>(
    '/ws/runs/:id/feed',
    { websocket: true },
    (socket, req) => {
      runs.attachFeed(req.params.id, req.query.device ?? '', socket);
    },
  );

  // ── built UI (production) ────────────────────────────────────────────────

  if (deps.app.uiDir) {
    // The copy taken at start: rebuilding apps/ui/dist doesn't change the page under this daemon.
    await app.register(fastifyStatic, { root: deps.app.uiDir });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/ws')) {
        reply.status(404).send({ error: 'not found' });
      } else {
        reply.sendFile('index.html');
      }
    });
  }

  return app;
}

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

/** Why a request is refused, if it is: a foreign host name or another site's page. */
export function refusal(host: string | undefined, origin: string | undefined, port: number | undefined): string | undefined {
  // DNS rebinding: a website's own name pointed at 127.0.0.1 arrives with that name as Host.
  const hostname = (host ?? '').replace(/:\d+$/, '').toLowerCase();
  if (!LOOPBACK.includes(hostname)) return `the host ${host ?? '(none)'} isn't this computer`;
  // Browsers name the page a request comes from; programs (the CLI, test workers) send no Origin.
  if (origin !== undefined && !LOOPBACK.some((h) => origin === `http://${h}:${port}`)) return `${origin} isn't PlaywriteTester's own page`;
  return undefined;
}

