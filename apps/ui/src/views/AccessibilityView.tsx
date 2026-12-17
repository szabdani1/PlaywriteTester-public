// Accessibility (docs/plans/accessibility.md): the current app's issues from
// its runs (every screen of its recorded routines, on every size), and the
// inspector: a routine's screen replayed in a live browser, then its tab
// order, what a screen reader reads, the audit and vision simulations.
import { IMPACTS, screensOf, variantPlan, type A11yFinding, type A11yIssue, type A11yPlace, type FlowConfig, type SessionInfo } from '@pwt/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Accessibility, ChevronDown, ChevronRight, ExternalLink, Footprints, ScanEye, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { AccessibilityInspector } from '../components/accessibility/AccessibilityInspector.tsx';
import { Badge, Button, Callout, EmptyState, PageHeader, Panel } from '../components/ui.tsx';
import { api } from '../lib/api.ts';
import { relativeTime, type Tone } from '../lib/format.ts';
import { useEnvState, useSessions, useWorkspace } from '../lib/queries.ts';

const IMPACT_TONE: Record<A11yFinding['impact'], Tone> = { critical: 'err', serious: 'err', moderate: 'warn', minor: 'neutral' };
/** The live browser the inspector uses (reused while it's open). */
const INSPECT_LABEL = 'accessibility';

type Mode = 'issues' | 'inspect';
/** What the inspector shows: a routine (or one of its variants), one of its screens, on a size. */
interface Target {
  routineId: string;
  variantId?: string;
  step: number;
  deviceId: string;
}

export function AccessibilityView() {
  const [mode, setMode] = useState<Mode>('issues');
  const [target, setTarget] = useState<Target>();
  const inspect = (t: Target) => {
    setTarget(t);
    setMode('inspect');
  };
  return (
    <div className="page page--wide">
      <PageHeader
        title="Accessibility"
        subtitle="Every screen of your recorded routines, checked on every size when they run (WCAG 2 A/AA, keyboard-only controls, headings, link names). Issues are notes: runs still pass."
        actions={
          <div className="segmented" role="radiogroup" aria-label="View">
            <button type="button" role="radio" className="segmented__item" aria-checked={mode === 'issues'} onClick={() => setMode('issues')}>
              Issues
            </button>
            <button type="button" role="radio" className="segmented__item" aria-checked={mode === 'inspect'} onClick={() => setMode('inspect')}>
              Inspect a screen
            </button>
          </div>
        }
      />
      {mode === 'issues' ? <IssuesList onInspect={inspect} /> : <Inspect target={target} onTarget={setTarget} />}
    </div>
  );
}

// ── the issues runs found ────────────────────────────────────────────────

function IssuesList({ onInspect }: { onInspect: (t: Target) => void }) {
  const { data: ws } = useWorkspace();
  const { data: report } = useQuery({ queryKey: ['accessibility', ws?.app.id], queryFn: api.accessibility, refetchInterval: 15_000 });
  const [impact, setImpact] = useState<'all' | 'serious'>('all');
  const [size, setSize] = useState('');
  const [routine, setRoutine] = useState('');
  if (!ws || !report) return null;

  const placeOk = (p: A11yPlace) => (!size || p.deviceId === size) && (!routine || p.routineId === routine);
  const issues = report.issues
    .filter((i) => impact === 'all' || i.impact === 'critical' || i.impact === 'serious')
    .map((i) => ({ ...i, places: i.places.filter(placeOk) }))
    .filter((i) => i.places.length);
  const counts = Object.fromEntries(IMPACTS.map((k) => [k, report.issues.filter((i) => i.impact === k).length]));
  const sizes = [...new Set(report.issues.flatMap((i) => i.places.map((p) => p.deviceId)))];
  const routines = [...new Map(report.issues.flatMap((i) => i.places.map((p) => [p.routineId, p.routineName] as const))).entries()];
  const deviceName = (id: string) => ws.devices.find((d) => d.id === id)?.name ?? id;

  if (report.screens === 0) {
    return (
      <Panel padded={false}>
        <EmptyState icon={Accessibility} title="No screens checked yet">
          Run a routine (Routines → Run…) or a test plan: each screen of its recorded routines is checked on every size, and what's found shows here. Or inspect a screen now.
        </EmptyState>
      </Panel>
    );
  }
  return (
    <>
      <div className="a11y-summary">
        <span>
          <strong>{report.issues.length}</strong> issue{report.issues.length === 1 ? '' : 's'} on {report.screens} screen{report.screens === 1 ? '' : 's'}
          <span className="faint"> · from {report.runs} run{report.runs === 1 ? '' : 's'}{report.checkedAt ? `, the newest ${relativeTime(report.checkedAt)}` : ''}</span>
        </span>
        <span className="row" style={{ gap: 6 }}>
          {IMPACTS.map((k) => (counts[k] ? <Badge key={k} tone={IMPACT_TONE[k]}>{`${counts[k]} ${k}`}</Badge> : null))}
        </span>
        <span className="grow" />
        <div className="segmented" role="radiogroup" aria-label="Impact">
          <button type="button" role="radio" className="segmented__item" aria-checked={impact === 'all'} onClick={() => setImpact('all')}>
            All
          </button>
          <button type="button" role="radio" className="segmented__item" aria-checked={impact === 'serious'} onClick={() => setImpact('serious')}>
            Serious
          </button>
        </div>
        <select className="select select--sm" value={size} onChange={(e) => setSize(e.target.value)} aria-label="Size">
          <option value="">Every size</option>
          {sizes.map((d) => (
            <option key={d} value={d}>
              {deviceName(d)}
            </option>
          ))}
        </select>
        <select className="select select--sm" value={routine} onChange={(e) => setRoutine(e.target.value)} aria-label="Routine">
          <option value="">Every routine</option>
          {routines.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </div>
      {issues.length === 0 ? (
        <Panel padded={false}>
          <EmptyState icon={Accessibility} title={report.issues.length ? 'Nothing matches' : 'No issues found'}>
            {report.issues.length ? 'Change the filters above.' : `All ${report.screens} screens checked pass. Inspect one to look at its tab order and what a screen reader reads.`}
          </EmptyState>
        </Panel>
      ) : (
        <div className="stack">
          {issues.map((issue) => (
            <IssueCard key={issue.id} issue={issue} deviceName={deviceName} onInspect={onInspect} />
          ))}
        </div>
      )}
    </>
  );
}

function IssueCard({ issue, deviceName, onInspect }: { issue: A11yIssue; deviceName: (id: string) => string; onInspect: (t: Target) => void }) {
  const [open, setOpen] = useState(false);
  // The same screen on several sizes is one line.
  const screens = useMemo(() => {
    const map = new Map<string, A11yPlace[]>();
    for (const p of issue.places) {
      const key = `${p.routineId}|${p.variant?.id ?? ''}|${p.checkpoint}`;
      map.set(key, [...(map.get(key) ?? []), p]);
    }
    return [...map.values()];
  }, [issue.places]);
  const sample = issue.places[0]?.nodes ?? [];
  return (
    <section className="panel a11y-issue">
      <button type="button" className="a11y-issue__head" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <Badge tone={IMPACT_TONE[issue.impact]}>{issue.impact}</Badge>
        <span className="a11y-issue__help grow">{issue.help}</span>
        <span className="faint" style={{ whiteSpace: 'nowrap' }}>
          {screens.length} screen{screens.length === 1 ? '' : 's'}
        </span>
      </button>
      {open && (
        <div className="a11y-issue__body">
          <div className="faint a11y-issue__meta">
            {issue.wcag.join(' · ') || 'WCAG'} · <span className="mono">{issue.id}</span>
            {issue.helpUrl && (
              <>
                {' · '}
                <a href={issue.helpUrl} target="_blank" rel="noreferrer">
                  how to fix <ExternalLink size={11} />
                </a>
              </>
            )}
          </div>
          {sample.length > 0 && (
            <ul className="a11y-issue__nodes">
              {sample.slice(0, 5).map((n, i) => (
                <li key={i}>
                  <code className="truncate" title={n.html ?? n.label}>
                    {n.html ?? n.label}
                  </code>
                  {n.summary && <div className="faint">{n.summary.split('\n').slice(1).join(' ').trim() || n.summary}</div>}
                </li>
              ))}
            </ul>
          )}
          <table className="table a11y-places">
            <thead>
              <tr>
                <th>Routine</th>
                <th>Screen</th>
                <th>Sizes</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {screens.map((places) => {
                const p = places[0]!;
                return (
                  <tr key={`${p.routineId}|${p.variant?.id ?? ''}|${p.checkpoint}`}>
                    <td>
                      {p.routineName}
                      {p.variant && <span className="faint"> · {p.variant.name}</span>}
                    </td>
                    <td>
                      {p.checkpoint}
                      <div className="faint mono truncate a11y-places__url">{p.url.replace(/^https?:\/\/[^/]+/, '')}</div>
                    </td>
                    <td>
                      <span className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                        {places.map((x) => (
                          <Link key={x.deviceId} to={`/runs/${x.runId}/path/${x.deviceId}?checkpoint=${encodeURIComponent(x.checkpoint)}`} className="badge" title="Open the run's path at this screen">
                            {deviceName(x.deviceId)}
                            {x.nodes.length + (x.more ?? 0) > 1 ? ` ×${x.nodes.length + (x.more ?? 0)}` : ''}
                          </Link>
                        ))}
                      </span>
                    </td>
                    <td className="cell-actions">
                      <Button size="sm" icon={ScanEye} onClick={() => onInspect({ routineId: p.routineId, ...(p.variant ? { variantId: p.variant.id } : {}), step: p.step, deviceId: p.deviceId })} title="Replay to this screen in a live browser and inspect it">
                        Inspect
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ── inspect a screen live ────────────────────────────────────────────────

function Inspect({ target, onTarget }: { target?: Target; onTarget: (t?: Target) => void }) {
  const { data: ws } = useWorkspace();
  const { data: env } = useEnvState();
  const { data: sessions } = useSessions();
  const qc = useQueryClient();
  const recorded = ws?.routines.filter((r) => r.flowId) ?? [];
  const [routineId, setRoutineId] = useState(target?.routineId ?? recorded[0]?.id ?? '');
  const [variantId, setVariantId] = useState(target?.variantId ?? '');
  const [step, setStep] = useState<number | undefined>(target?.step);
  const [deviceId, setDeviceId] = useState(target?.deviceId ?? ws?.devices.find((d) => d.category === 'desktop')?.id ?? ws?.devices[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [shownKey, setShownKey] = useState<string>();

  const flowId = recorded.find((r) => r.id === routineId)?.flowId;
  const { data: flow } = useQuery<FlowConfig>({ queryKey: ['flow', flowId], queryFn: () => api.flow(flowId!), enabled: !!flowId, staleTime: 30_000 });
  const variant = flow?.variants?.find((v) => v.id === variantId);
  const steps = useMemo(() => {
    if (!flow) return [];
    try {
      return variant ? variantPlan(flow, variant).steps : flow.steps;
    } catch {
      return flow.steps;
    }
  }, [flow, variant]);
  const screens = screensOf(steps);
  const session = sessions?.find((s) => s.label === INSPECT_LABEL);
  const key = `${routineId}|${variantId}|${step}|${deviceId}`;

  // Picking another routine or variant: its first screen.
  useEffect(() => {
    if (screens.length && (step === undefined || !screens.some((s) => s.step === step))) setStep(screens.at(-1)!.step);
  }, [screens, step]);

  const show = async (t: Target) => {
    setBusy(true);
    setError(undefined);
    try {
      let s: SessionInfo | undefined = session;
      if (!s) s = await api.createSession(t.deviceId, undefined, INSPECT_LABEL);
      else if (s.device.id !== t.deviceId) s = await api.setDevice(s.id, t.deviceId);
      await qc.invalidateQueries({ queryKey: ['sessions'] });
      await api.a11yScreen(s.id, { routineId: t.routineId, ...(t.variantId ? { variantId: t.variantId } : {}), step: t.step });
      setShownKey(`${t.routineId}|${t.variantId ?? ''}|${t.step}|${t.deviceId}`);
    } catch (err) {
      setError((err as Error).message.split('\n')[0]);
    } finally {
      setBusy(false);
    }
  };

  // Came here from an issue: show its screen at once.
  useEffect(() => {
    if (target && env?.status === 'running') {
      onTarget();
      void show(target);
    }
  }, [target, env?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!ws) return null;
  if (env?.status !== 'running') {
    return (
      <Callout tone="warn" icon={TriangleAlert}>
        Start a site first (the top bar): the screen is replayed on it.
      </Callout>
    );
  }
  if (!recorded.length) {
    return (
      <Panel padded={false}>
        <EmptyState icon={Footprints} title="No recorded routines">
          Record one (Routines → New routine): its screens can be inspected here.
        </EmptyState>
      </Panel>
    );
  }
  return (
    <div className="stack">
      <div className="a11y-summary">
        <select className="select select--sm" value={routineId} onChange={(e) => (setRoutineId(e.target.value), setVariantId(''), setStep(undefined))} aria-label="Routine">
          {recorded.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
        {(flow?.variants?.length ?? 0) > 0 && (
          <select className="select select--sm" value={variantId} onChange={(e) => (setVariantId(e.target.value), setStep(undefined))} aria-label="Variant">
            <option value="">Default</option>
            {flow!.variants!.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        )}
        <select className="select select--sm" value={step ?? ''} onChange={(e) => setStep(Number(e.target.value))} aria-label="Screen">
          {screens.map((s) => (
            <option key={s.step} value={s.step}>
              {s.checkpoint}
            </option>
          ))}
        </select>
        <select className="select select--sm" value={deviceId} onChange={(e) => setDeviceId(e.target.value)} aria-label="Size">
          {ws.devices.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
        <Button variant="primary" icon={ScanEye} loading={busy} disabled={step === undefined} onClick={() => void show({ routineId, ...(variantId ? { variantId } : {}), step: step!, deviceId })}>
          {shownKey === key ? 'Replay again' : 'Show this screen'}
        </Button>
        {busy && <span className="faint">Replaying the routine to this screen (signing in with a fresh code takes a moment)…</span>}
      </div>
      {error && (
        <Callout tone="err" icon={TriangleAlert}>
          {error}
        </Callout>
      )}
      {session ? (
        <div className="a11y">
          <AccessibilityInspector session={session} />
        </div>
      ) : (
        <Panel padded={false}>
          <EmptyState icon={ScanEye} title="Pick a screen">
            The browser replays the routine to it (signing in as its account), then shows its tab order, what a screen reader reads, and its issues.
          </EmptyState>
        </Panel>
      )}
    </div>
  );
}
