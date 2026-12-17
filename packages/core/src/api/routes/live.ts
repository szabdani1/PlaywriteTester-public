// Live browsers: sessions and the recorder.
import { type CreateSessionRequest, FlowStepSchema, type RecorderAnswer, type RecorderMode } from '@pwt/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parseInput } from '../../errors.ts';
import type { ApiDeps } from '../deps.ts';
import { Bodies, parse } from '../validate.ts';

export function liveRoutes(app: FastifyInstance, deps: ApiDeps) {
  const { sessions } = deps;
  // ── live sessions ────────────────────────────────────────────────────────

  app.get('/api/sessions', async () => sessions.list());

  app.post<{ Body: CreateSessionRequest }>('/api/sessions', async (req) => {
    const body = parse(Bodies.createSession, req.body);
    return sessions.create(body.deviceId, body.url, body.label);
  });

  app.delete<{ Params: { id: string } }>('/api/sessions/:id', async (req) => {
    await sessions.close(req.params.id);
    return { ok: true };
  });

  app.post<{ Params: { id: string }; Body: { url: string } }>('/api/sessions/:id/navigate', async (req) => {
    const session = sessions.get(req.params.id);
    await session.navigate(parse(Bodies.navigate, req.body).url);
    return session.info();
  });

  app.post<{ Params: { id: string }; Body: { action: 'back' | 'forward' | 'reload' } }>(
    '/api/sessions/:id/history',
    async (req) => {
      const session = sessions.get(req.params.id);
      await session.history(parse(Bodies.history, req.body).action);
      return session.info();
    },
  );

  app.post<{ Params: { id: string }; Body: { label?: string } }>('/api/sessions/:id/label', async (req) => {
    sessions.setLabel(req.params.id, parse(Bodies.label, req.body).label);
    return sessions.get(req.params.id).info();
  });

  app.post<{ Params: { id: string }; Body: { deviceId: string } }>('/api/sessions/:id/device', async (req) => {
    await sessions.setDevice(req.params.id, parse(Bodies.device, req.body).deviceId);
    return sessions.get(req.params.id).info();
  });

  app.get<{ Params: { id: string } }>('/api/sessions/:id/screenshot', async (req, reply) => {
    const png = await sessions.get(req.params.id).screenshot();
    reply.type('image/png');
    return png;
  });

  // ── recorder (live session → flow steps) ─────────────────────────────────

  app.get<{ Params: { id: string } }>('/api/sessions/:id/recorder', async (req) => sessions.recorderState(req.params.id));

  app.post<{ Params: { id: string }; Body: { steps?: unknown } | undefined }>('/api/sessions/:id/recorder/start', async (req) => {
    const steps = req.body?.steps === undefined ? undefined : parseInput(z.array(FlowStepSchema), req.body.steps);
    sessions.startRecording(req.params.id, steps);
    return sessions.recorderState(req.params.id);
  });

  app.post<{ Params: { id: string } }>('/api/sessions/:id/recorder/stop', async (req) => {
    sessions.stopRecording(req.params.id);
    return sessions.recorderState(req.params.id);
  });

  app.post<{ Params: { id: string }; Body: { mode: RecorderMode } }>('/api/sessions/:id/recorder/mode', async (req) => {
    sessions.setRecorderMode(req.params.id, parse(Bodies.recorderMode, req.body).mode);
    return sessions.recorderState(req.params.id);
  });

  app.put<{ Params: { id: string }; Body: { steps: unknown } }>('/api/sessions/:id/recorder/steps', async (req) => {
    sessions.setRecordedSteps(req.params.id, parseInput(z.array(FlowStepSchema), req.body?.steps));
    return sessions.recorderState(req.params.id);
  });

  app.post<{ Params: { id: string }; Body: { name: string } }>('/api/sessions/:id/recorder/checkpoint', async (req) => {
    sessions.addCheckpoint(req.params.id, parse(Bodies.checkpoint, req.body).name);
    return sessions.recorderState(req.params.id);
  });

  app.post<{ Params: { id: string } }>('/api/sessions/:id/recorder/url-check', async (req) => {
    sessions.addUrlCheck(req.params.id);
    return sessions.recorderState(req.params.id);
  });

  // Uploads arrive base64-encoded in the answer.
  app.post<{ Params: { id: string }; Body: RecorderAnswer }>('/api/sessions/:id/recorder/answer', { bodyLimit: 64 * 1024 * 1024 }, async (req) => {
    await sessions.answerRecorder(req.params.id, parse(Bodies.recorderAnswer, req.body));
    return sessions.recorderState(req.params.id);
  });

  /** The routine editor's "Show me": one of its variants, in this browser. */
  app.post<{ Params: { id: string } }>('/api/sessions/:id/recorder/show-variant', async (req, reply) => {
    const body = parse(Bodies.showVariant, req.body);
    sessions.showVariant(req.params.id, body.variant, body.inputs);
    reply.status(202);
    return sessions.recorderState(req.params.id);
  });

  app.post<{ Params: { id: string } }>('/api/sessions/:id/recorder/end-variant', async (req) => {
    return { steps: await sessions.endVariant(req.params.id) };
  });

  app.put<{ Params: { id: string }; Body: { steps: unknown } }>('/api/sessions/:id/recorder/variant-steps', async (req) => {
    sessions.setVariantSteps(req.params.id, parseInput(z.array(FlowStepSchema), req.body?.steps));
    return sessions.recorderState(req.params.id);
  });

  app.post<{ Params: { id: string } }>('/api/sessions/:id/recorder/replay', async (req, reply) => {
    sessions.replayRecording(req.params.id, parse(Bodies.replay, req.body).inputs);
    reply.status(202);
    return sessions.recorderState(req.params.id);
  });
}
