// The Android tab: the tools and Android versions (installed in the
// background, with progress), the Android devices (their settings, their
// emulators), and the layout problems runs on them found.
import { a11yReport } from '@pwt/shared';
import type { FastifyInstance } from 'fastify';
import type { ApiDeps } from '../deps.ts';
import { Bodies, parse } from '../validate.ts';

export function androidRoutes(app: FastifyInstance, deps: ApiDeps) {
  const { android, runs } = deps;

  app.get('/api/android', async () => android.state());

  app.post('/api/android/tools', async () => android.installTools());
  app.post('/api/android/hypervisor', async () => android.hypervisor());
  app.post<{ Params: { version: string } }>('/api/android/versions/:version', async (req) => android.addVersion(Number(req.params.version)));
  app.delete<{ Params: { version: string } }>('/api/android/versions/:version', async (req) => {
    android.removeVersion(Number(req.params.version));
    return { ok: true };
  });

  app.post<{ Body: unknown }>('/api/android/devices', async (req) => android.saveDevice(parse(Bodies.androidDevice, req.body)));
  app.put<{ Params: { id: string }; Body: unknown }>('/api/android/devices/:id', async (req) => android.saveDevice(parse(Bodies.androidDevice, req.body), req.params.id));
  app.delete<{ Params: { id: string } }>('/api/android/devices/:id', async (req) => {
    await android.removeDevice(req.params.id);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/android/devices/:id/start', async (req) => {
    await android.startEmulator(req.params.id);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/android/devices/:id/stop', async (req) => {
    await android.stopEmulator(req.params.id);
    return { ok: true };
  });

  /** What breaks on the current app's screens on Android devices: from the latest run of each routine (and variant) on each. */
  app.get('/api/android/layout', async () => {
    const ws = deps.workspace();
    const onAndroid = (deviceId: string) => !!ws.devices.get(deviceId)?.android;
    return a11yReport(
      runs.list().filter((r) => r.app === ws.app.id && r.devices.some((d) => onAndroid(d.device.id))),
      (s) => s.layout ?? [],
    );
  });
}
