// Accessibility: the app's issues from its runs (every screen, on every size),
// and the inspector: a routine's screen replayed in a live browser, then what
// a keyboard or screen reader user gets there.
import { a11yReport, variantPlan } from '@pwt/shared';
import { auditPage, readingOrder } from '@pwt/shared/instrument';
import type { FastifyInstance } from 'fastify';
import * as a11y from '../../devices/a11y.ts';
import { ConflictError, NotFoundError } from '../../errors.ts';
import type { ApiDeps } from '../deps.ts';
import { Bodies, parse } from '../validate.ts';

export function accessibilityRoutes(app: FastifyInstance, deps: ApiDeps) {
  const { sessions, runs } = deps;

  /** The current app's issues, from the latest run of each routine (and variant) on each size. */
  app.get('/api/accessibility', async () => {
    const id = deps.workspace().app.id;
    return a11yReport(runs.list().filter((r) => r.app === id));
  });

  // ── the inspector (a live session) ───────────────────────────────────────

  const pageOf = (id: string) => {
    const session = sessions.get(id);
    if (!session.playwrightPage) throw new ConflictError('this device can’t be inspected');
    return session.playwrightPage();
  };

  /** Replays a routine (or one of its variants) to one of its screens: the steps up to `step` (of what that run plays). */
  app.post<{ Params: { id: string }; Body: unknown }>('/api/sessions/:id/a11y/screen', async (req) => {
    const body = parse(Bodies.a11yScreen, req.body);
    const ws = deps.workspace();
    const flowId = ws.routines.find((r) => r.id === body.routineId)?.flowId;
    const flow = flowId ? ws.flows.get(flowId)?.flow : undefined;
    if (!flow) throw new NotFoundError(`no recorded routine "${body.routineId}"`);
    const variant = body.variantId ? flow.variants?.find((v) => v.id === body.variantId) : undefined;
    if (body.variantId && !variant) throw new NotFoundError(`"${flow.name}" has no variant "${body.variantId}"`);
    const steps = variant ? variantPlan(flow, variant).steps : flow.steps;
    if (body.step >= steps.length) throw new NotFoundError(`"${flow.name}" has no step ${body.step + 1}`);
    await sessions.showScreen(req.params.id, { flow, ...(variant ? { variant } : {}), steps, step: body.step });
    return sessions.get(req.params.id).info();
  });

  app.get<{ Params: { id: string } }>('/api/sessions/:id/a11y/focus', async (req) => a11y.focusInfo(pageOf(req.params.id)));

  app.post<{ Params: { id: string }; Body: unknown }>('/api/sessions/:id/a11y/press', async (req) => a11y.press(pageOf(req.params.id), parse(Bodies.a11yPress, req.body).key));

  app.post<{ Params: { id: string }; Body: unknown }>('/api/sessions/:id/a11y/tab-walk', async (req) => a11y.tabWalk(pageOf(req.params.id), parse(Bodies.a11yWalk, req.body).max));

  app.get<{ Params: { id: string } }>('/api/sessions/:id/a11y/reading', async (req) => readingOrder(pageOf(req.params.id)));

  app.post<{ Params: { id: string } }>('/api/sessions/:id/a11y/audit', async (req) => auditPage(pageOf(req.params.id)));

  app.post<{ Params: { id: string }; Body: unknown }>('/api/sessions/:id/a11y/locate', async (req) => {
    const found = await a11y.locate(pageOf(req.params.id), parse(Bodies.a11yLocate, req.body));
    if (!found) throw new NotFoundError('not on the page (any more)');
    return found;
  });

  app.put<{ Params: { id: string }; Body: unknown }>('/api/sessions/:id/vision', async (req) => {
    const session = sessions.get(req.params.id);
    if (!session.setVision) throw new ConflictError('this device can’t simulate vision');
    await session.setVision(parse(Bodies.vision, req.body));
    return session.info();
  });
}
