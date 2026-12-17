// Android (docs/plans/android-emulators.md): Android emulators as sizes that
// routines and test plans pick, tapped and typed into for real (the on-screen
// keyboard included). Here: the devices and their settings (Android version,
// text size, dark mode, landscape), their emulators, the Android versions,
// what breaks on the app's screens on them (with the screen as it was), and a
// live emulator screen to try things by hand.
import { ANDROID_PROFILES, androidLabel, FONT_SCALES, screensOf, variantPlan, type A11yFinding, type A11yIssue, type AndroidDeviceInfo, type AndroidState, type FlowConfig, type SessionInfo } from '@pwt/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Download, LoaderCircle, Pencil, Play, Plus, RotateCw, Smartphone, Square, Trash2, TriangleAlert, X, Zap } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { DeviceScreen } from '../components/DeviceScreen.tsx';
import { ConfirmDialog, Modal } from '../components/Modal.tsx';
import { Badge, Button, Callout, EmptyState, Field, PageHeader, Panel, StatusDot } from '../components/ui.tsx';
import { api, type AndroidDeviceInput } from '../lib/api.ts';
import { relativeTime, type Tone } from '../lib/format.ts';
import { useAction, useEnvState, useSessions, useWorkspace } from '../lib/queries.ts';

const IMPACT_TONE: Record<A11yFinding['impact'], Tone> = { critical: 'err', serious: 'err', moderate: 'warn', minor: 'neutral' };
const liveLabel = (deviceId: string) => `android:${deviceId}`;
const gb = (bytes?: number) => (bytes ? `${(bytes / 1e9).toFixed(1)} GB` : '');

export function AndroidView() {
  const { data: state } = useQuery({ queryKey: ['android'], queryFn: api.android, refetchInterval: 10_000 });
  const [editing, setEditing] = useState<AndroidDeviceInfo | 'new'>();
  const [live, setLive] = useState<string>();
  if (!state) return null;
  return (
    <div className="page page--wide">
      <PageHeader
        title="Android"
        subtitle="Real Android phones and tablets (emulators) as sizes: routines and test plans tap them and type through their own keyboard, with a picture of each screen. Pick them like any size."
        actions={
          state.ready && (
            <Button variant="primary" icon={Plus} onClick={() => setEditing('new')}>
              Add an Android device
            </Button>
          )
        }
      />
      <Setup state={state} />
      {live ? (
        <LiveScreen deviceId={live} onClose={() => setLive(undefined)} />
      ) : (
        <>
          <Devices state={state} onEdit={setEditing} onLive={setLive} />
          <LayoutIssues />
          <Versions state={state} />
        </>
      )}
      {editing && <DeviceDialog state={state} device={editing === 'new' ? undefined : editing} onClose={() => setEditing(undefined)} />}
    </div>
  );
}

// ── setup: the tools, speed, an install in progress ──────────────────────

function Setup({ state }: { state: AndroidState }) {
  const tools = useAction(api.androidInstallTools);
  const hyper = useAction(api.androidHypervisor);
  const job = state.job;
  return (
    <>
      {!state.ready && (
        <Callout tone="warn" icon={TriangleAlert}>
          <div className="stack" style={{ gap: 8 }}>
            <span>{state.missing}. The tools (adb, the emulator, about 1 GB) go into {state.home}; no admin rights needed.</span>
            <span>
              <Button size="sm" variant="primary" icon={Download} loading={tools.isPending} disabled={job?.status === 'running'} onClick={() => tools.mutate([])}>
                Install the Android tools
              </Button>
            </span>
          </div>
        </Callout>
      )}
      {state.acceleration && !state.acceleration.ok && (
        <Callout tone="warn" icon={Zap}>
          <div className="stack" style={{ gap: 8 }}>
            <span>The emulator runs without hardware acceleration (very slow): {state.acceleration.text}</span>
            <span>
              <Button size="sm" loading={hyper.isPending} onClick={() => hyper.mutate([])}>
                Turn on Windows Hypervisor Platform
              </Button>
            </span>
          </div>
        </Callout>
      )}
      {job && (job.status === 'running' || Date.now() - (job.endedAt ?? 0) < 60_000) && (
        <Panel title={job.title} actions={<Badge tone={job.status === 'failed' ? 'err' : job.status === 'done' ? 'ok' : 'info'}>{job.status === 'running' ? (job.percent !== undefined ? `${job.percent} %` : 'working') : job.status}</Badge>}>
          {job.step && <div>{job.step}</div>}
          {job.error && <div className="tone-text-err">{job.error}</div>}
          {job.lines.length > 0 && <pre className="android-job__log">{job.lines.slice(-8).join('\n')}</pre>}
        </Panel>
      )}
    </>
  );
}

// ── the devices ──────────────────────────────────────────────────────────

const EMULATOR_WORD: Record<string, string> = { making: 'Making the emulator', booting: 'Starting', preparing: 'Preparing', ready: 'Ready', stopping: 'Stopping' };

function Devices({ state, onEdit, onLive }: { state: AndroidState; onEdit: (d: AndroidDeviceInfo) => void; onLive: (id: string) => void }) {
  const qc = useQueryClient();
  const refresh = () => void qc.invalidateQueries({ queryKey: ['android'] });
  const start = useAction(api.androidStart);
  const stop = useAction(api.androidStop);
  const remove = useAction(api.androidRemoveDevice, { success: 'Removed' });
  const [removing, setRemoving] = useState<AndroidDeviceInfo>();
  return (
    <Panel title="Android devices" padded={false}>
      {state.devices.length === 0 ? (
        <EmptyState icon={Smartphone} title="No Android devices yet">
          Add one (a phone or a tablet, its Android version and settings): routines and test plans can then pick it like any size.
        </EmptyState>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Device</th>
              <th>Settings</th>
              <th>Emulator</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {state.devices.map((d) => {
              const e = d.emulator;
              const busy = e && e.state !== 'ready';
              return (
                <tr key={d.id}>
                  <td>
                    <span className="row" style={{ gap: 8 }}>
                      <Smartphone size={15} className="faint" />
                      <span className="item-title">{d.name}</span>
                    </span>
                    <div className="faint">{ANDROID_PROFILES[d.android.profile]?.name ?? d.android.profile}</div>
                  </td>
                  <td>
                    {androidLabel(d.android)}
                    {!d.installed && <Badge tone="warn">Android {d.android.version} not installed</Badge>}
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {e ? (
                      <span className="row" style={{ gap: 6 }}>
                        <StatusDot tone={e.inRun ? 'accent' : busy ? 'info' : 'ok'} pulse={!!busy || e.inRun} />
                        {e.inRun ? 'In a run' : (EMULATOR_WORD[e.state] ?? e.state)}
                        {busy && <span className="faint">{relativeTime(e.since)}</span>}
                      </span>
                    ) : (
                      <span className="faint">Off</span>
                    )}
                  </td>
                  <td className="cell-actions">
                    <Button size="sm" icon={Play} disabled={!d.installed || !!e?.inRun} onClick={() => onLive(d.id)} title="Its screen live: tap and type by hand, open a routine at one of its screens">
                      Live
                    </Button>
                    {e ? (
                      <Button size="sm" variant="ghost" icon={Square} disabled={!!e.inRun} loading={stop.isPending} onClick={() => stop.mutate([d.id], { onSuccess: refresh })} title="Stop its emulator" aria-label={`Stop ${d.name}`} />
                    ) : (
                      <Button size="sm" variant="ghost" icon={Zap} disabled={!d.installed} loading={start.isPending} onClick={() => start.mutate([d.id], { onSuccess: refresh })} title="Start its emulator now (about half a minute), so runs don't wait for it" aria-label={`Start ${d.name}`} />
                    )}
                    <Button size="sm" variant="ghost" icon={Pencil} onClick={() => onEdit(d)} title="Change it" aria-label={`Change ${d.name}`} />
                    <Button size="sm" variant="ghost" icon={Trash2} disabled={!!e} onClick={() => setRemoving(d)} title={e ? 'Stop its emulator first' : 'Remove it'} aria-label={`Remove ${d.name}`} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {removing && (
        <ConfirmDialog title={`Remove ${removing.name}?`} confirm="Remove" danger icon={Trash2} busy={remove.isPending} onClose={() => setRemoving(undefined)} onConfirm={() => remove.mutate([removing.id], { onSuccess: () => (setRemoving(undefined), refresh()) })}>
          Routines and test plans that pick it skip it. Its emulator stays on disk until its Android version is removed.
        </ConfirmDialog>
      )}
    </Panel>
  );
}

function DeviceDialog({ state, device, onClose }: { state: AndroidState; device?: AndroidDeviceInfo; onClose: () => void }) {
  const qc = useQueryClient();
  const installed = state.versions.filter((v) => v.installed);
  const [form, setForm] = useState<AndroidDeviceInput>(
    device
      ? { name: device.name, profile: device.android.profile, version: device.android.version, fontScale: device.android.fontScale, dark: device.android.dark, landscape: device.android.landscape }
      : { name: '', profile: 'pixel_8', version: installed[0]?.version ?? 15, fontScale: 1, dark: false, landscape: false },
  );
  const set = (patch: Partial<AndroidDeviceInput>) => setForm({ ...form, ...patch });
  const suggested = `${ANDROID_PROFILES[form.profile]?.name ?? form.profile} · ${androidLabel(form)}`;
  const save = useAction(api.androidSaveDevice, { success: device ? 'Saved' : 'Added' });
  const saved = () => {
    void qc.invalidateQueries({ queryKey: ['android'] });
    void qc.invalidateQueries({ queryKey: ['workspace'] });
    onClose();
  };
  return (
    <Modal
      title={device ? `Android device · ${device.name}` : 'Add an Android device'}
      onClose={onClose}
      foot={
        <Button variant="primary" loading={save.isPending} onClick={() => save.mutate([{ ...form, name: form.name.trim() || suggested }, device?.id], { onSuccess: saved })}>
          {device ? 'Save' : 'Add'}
        </Button>
      }
    >
      <Field label="Phone or tablet">
        <select className="select" value={form.profile} onChange={(e) => set({ profile: e.target.value })}>
          {Object.entries(ANDROID_PROFILES).map(([id, p]) => (
            <option key={id} value={id}>
              {p.name} ({p.tablet ? 'tablet' : 'phone'}, {p.width}×{p.height})
            </option>
          ))}
        </select>
      </Field>
      <Field label="Android version">
        <select className="select" value={form.version} onChange={(e) => set({ version: Number(e.target.value) })}>
          {state.versions.map((v) => (
            <option key={v.version} value={v.version}>
              Android {v.version}
              {v.installed ? '' : ' (not installed: install it below)'}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Text size (Android's font size setting)">
        <select className="select" value={form.fontScale} onChange={(e) => set({ fontScale: Number(e.target.value) })}>
          {Object.entries(FONT_SCALES).map(([scale, label]) => (
            <option key={scale} value={scale}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <label className="row" style={{ gap: 8 }}>
        <input type="checkbox" checked={form.dark} onChange={(e) => set({ dark: e.target.checked })} /> Dark mode
      </label>
      <label className="row" style={{ gap: 8 }}>
        <input type="checkbox" checked={form.landscape} onChange={(e) => set({ landscape: e.target.checked })} /> Landscape
      </label>
      <Field label="Name (what sizes call it)">
        <input className="input" value={form.name} placeholder={suggested} onChange={(e) => set({ name: e.target.value })} />
      </Field>
    </Modal>
  );
}

// ── Android versions ─────────────────────────────────────────────────────

function Versions({ state }: { state: AndroidState }) {
  const qc = useQueryClient();
  const add = useAction(api.androidAddVersion);
  const remove = useAction(api.androidRemoveVersion, { success: 'Removed' });
  const running = state.job?.status === 'running';
  return (
    <Panel title="Android versions" padded={false} actions={!state.online && <Badge tone="warn">offline: Google's list can't be read</Badge>}>
      <table className="table">
        <tbody>
          {state.versions.map((v) => (
            <tr key={v.version}>
              <td className="item-title">Android {v.version}</td>
              <td className="faint">{v.devices.length ? `used by ${v.devices.length} device${v.devices.length === 1 ? '' : 's'}` : ''}</td>
              <td>{v.installed ? <Badge tone="ok">installed</Badge> : <span className="faint">{gb(v.bytes)}</span>}</td>
              <td className="cell-actions">
                {v.installed ? (
                  <Button size="sm" variant="ghost" icon={Trash2} disabled={v.devices.length > 0 || running} onClick={() => remove.mutate([v.version], { onSuccess: () => void qc.invalidateQueries({ queryKey: ['android'] }) })} title={v.devices.length ? 'Devices use it' : 'Remove it (frees its disk space)'} aria-label={`Remove Android ${v.version}`} />
                ) : (
                  <Button size="sm" icon={Download} disabled={!state.ready || running} loading={add.isPending && add.variables?.[0] === v.version} onClick={() => add.mutate([v.version])}>
                    Install
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  );
}

// ── what breaks on Android screens ───────────────────────────────────────

function LayoutIssues() {
  const { data: ws } = useWorkspace();
  const { data: report } = useQuery({ queryKey: ['androidLayout', ws?.app.id], queryFn: api.androidLayout, refetchInterval: 15_000 });
  if (!ws || !report) return null;
  const deviceName = (id: string) => ws.devices.find((d) => d.id === id)?.name ?? id;
  return (
    <Panel
      title="What breaks on Android screens"
      actions={<span className="faint">{report.screens ? `${report.screens} screens checked, from ${report.runs} run${report.runs === 1 ? '' : 's'}` : ''}</span>}
      padded={false}
    >
      {report.screens === 0 ? (
        <EmptyState icon={Smartphone} title="No Android runs yet">
          Run a routine or a test plan on an Android device: each screen and each moment of typing (the keyboard open) is checked, with a picture.
        </EmptyState>
      ) : report.issues.length === 0 ? (
        <EmptyState icon={Smartphone} title="Nothing breaks">
          The {report.screens} screens checked fit: no sideways scrolling, nothing cut off or under the keyboard.
        </EmptyState>
      ) : (
        <div className="stack android-issues">
          {report.issues.map((issue) => (
            <LayoutIssue key={issue.id} issue={issue} deviceName={deviceName} />
          ))}
        </div>
      )}
    </Panel>
  );
}

function LayoutIssue({ issue, deviceName }: { issue: A11yIssue; deviceName: (id: string) => string }) {
  const [big, setBig] = useState<string>();
  return (
    <section className="android-issue">
      <div className="row" style={{ gap: 8 }}>
        <Badge tone={IMPACT_TONE[issue.impact]}>{issue.impact}</Badge>
        <strong className="grow">{issue.help}</strong>
        <span className="faint">{issue.places.length} screen{issue.places.length === 1 ? '' : 's'}</span>
      </div>
      <div className="android-issue__places">
        {issue.places.slice(0, 12).map((p, i) => (
          <figure key={i} className="android-place">
            {p.picture ? (
              <button type="button" className="android-place__shot" onClick={() => setBig(api.runFileUrl(p.runId, p.picture!))} title="See the screen as it was">
                <img src={api.runFileUrl(p.runId, p.picture)} alt="" loading="lazy" />
              </button>
            ) : (
              <span className="android-place__shot android-place__shot--none" />
            )}
            <figcaption>
              <div className="truncate" title={p.routineName}>
                {p.routineName}
                {p.variant ? ` · ${p.variant.name}` : ''}
              </div>
              <div className="faint truncate">{p.typing ?? p.checkpoint}</div>
              <div className="faint truncate">
                <Link to={`/runs/${p.runId}/path/${p.deviceId}?checkpoint=${encodeURIComponent(p.checkpoint)}`}>{deviceName(p.deviceId)}</Link> · {p.nodes.map((n) => n.label).slice(0, 2).join(', ')}
              </div>
            </figcaption>
          </figure>
        ))}
      </div>
      {big && (
        <Modal title="The screen as it was" wide onClose={() => setBig(undefined)} foot={null}>
          <img src={big} alt="" className="android-big" />
        </Modal>
      )}
    </section>
  );
}

// ── the live screen ──────────────────────────────────────────────────────

function LiveScreen({ deviceId, onClose }: { deviceId: string; onClose: () => void }) {
  const { data: ws } = useWorkspace();
  const { data: env } = useEnvState();
  const { data: sessions } = useSessions();
  const qc = useQueryClient();
  const session = sessions?.find((s) => s.label === liveLabel(deviceId));
  const [error, setError] = useState<string>();
  const [opening, setOpening] = useState(false);
  const device = ws?.devices.find((d) => d.id === deviceId);
  const entry = ws?.environments.find((e) => e.id === env?.envId)?.entryUrl;

  const open = async () => {
    setOpening(true);
    setError(undefined);
    try {
      await api.createSession(deviceId, entry, liveLabel(deviceId));
      await qc.invalidateQueries({ queryKey: ['sessions'] });
    } catch (err) {
      setError((err as Error).message.split('\n')[0]);
    } finally {
      setOpening(false);
    }
  };
  const close = async (s?: SessionInfo) => {
    if (s) await api.closeSession(s.id).catch(() => {});
    await qc.invalidateQueries({ queryKey: ['sessions'] });
    onClose();
  };
  if (!device) return null;
  return (
    <Panel
      title={`${device.name} · live`}
      actions={
        <span className="row" style={{ gap: 6 }}>
          {session && (
            <>
              <Button size="sm" icon={ArrowLeft} onClick={() => void api.history(session.id, 'back')} title="Android's back button">
                Back
              </Button>
              <Button size="sm" icon={RotateCw} onClick={() => void api.history(session.id, 'reload')} title="Reload the page" aria-label="Reload" />
            </>
          )}
          <Button size="sm" icon={X} onClick={() => void close(session)}>
            Close
          </Button>
        </span>
      }
    >
      {!session ? (
        <div className="stack" style={{ alignItems: 'flex-start' }}>
          <p className="faint" style={{ margin: 0 }}>
            The emulator's whole screen, here: a click is a tap, a drag a swipe, typing goes through Android's keyboard. {entry ? `It opens ${entry}.` : 'Start a site first (the top bar) to open it there.'}
          </p>
          <Button variant="primary" icon={opening ? LoaderCircle : Play} loading={opening} onClick={() => void open()}>
            {opening ? 'Starting the emulator (about half a minute)…' : 'Open the live screen'}
          </Button>
          {error && (
            <Callout tone="err" icon={TriangleAlert}>
              {error}
            </Callout>
          )}
        </div>
      ) : (
        <div className="android-live">
          <div className="android-live__screen">
            <DeviceScreen streamKey={session.id} device={session.device} interactive status="Waiting for the first picture…" />
          </div>
          <OpenAtScreen session={session} />
        </div>
      )}
    </Panel>
  );
}

/** Replays a routine (or a variant) in the live screen up to one of its screens. */
function OpenAtScreen({ session }: { session: SessionInfo }) {
  const { data: ws } = useWorkspace();
  const recorded = ws?.routines.filter((r) => r.flowId) ?? [];
  const [routineId, setRoutineId] = useState(recorded[0]?.id ?? '');
  const [variantId, setVariantId] = useState('');
  const [step, setStep] = useState<number>();
  const show = useAction(api.a11yScreen);
  const flowId = recorded.find((r) => r.id === routineId)?.flowId;
  const { data: flow } = useQuery<FlowConfig>({ queryKey: ['flow', flowId], queryFn: () => api.flow(flowId!), enabled: !!flowId, staleTime: 30_000 });
  const variant = flow?.variants?.find((v) => v.id === variantId);
  const screens = useMemo(() => {
    if (!flow) return [];
    try {
      return screensOf(variant ? variantPlan(flow, variant).steps : flow.steps);
    } catch {
      return screensOf(flow.steps);
    }
  }, [flow, variant]);
  const chosen = step ?? screens.at(-1)?.step;
  if (!recorded.length) return null;
  return (
    <div className="android-live__side stack">
      <strong>Open a routine at one of its screens</strong>
      <p className="faint" style={{ margin: 0 }}>
        The emulator plays the routine up to that screen (signing in with a fresh code), then it's yours to try by hand.
      </p>
      <Field label="Routine">
        <select className="select" value={routineId} onChange={(e) => (setRoutineId(e.target.value), setVariantId(''), setStep(undefined))}>
          {recorded.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      </Field>
      {(flow?.variants?.length ?? 0) > 0 && (
        <Field label="Variant">
          <select className="select" value={variantId} onChange={(e) => (setVariantId(e.target.value), setStep(undefined))}>
            <option value="">Default</option>
            {flow!.variants!.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label="Screen">
        <select className="select" value={chosen ?? ''} onChange={(e) => setStep(Number(e.target.value))}>
          {screens.map((s) => (
            <option key={s.step} value={s.step}>
              {s.checkpoint}
            </option>
          ))}
        </select>
      </Field>
      <span>
        <Button variant="primary" icon={Play} loading={show.isPending} disabled={chosen === undefined} onClick={() => show.mutate([session.id, { routineId, ...(variantId ? { variantId } : {}), step: chosen! }])}>
          Open it
        </Button>
      </span>
    </div>
  );
}
