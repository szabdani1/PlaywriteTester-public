// A test plan: its routines in order, the sizes and input they run with, the
// variables they share; saved as a check (workspace/plans/<id>.yaml) that runs
// every routine as all its variants.
import { routineSizes, type CheckInput, type RoutineInfo, type RoutineInput, type RunInput } from '@pwt/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Archive, ArrowDown, ArrowLeft, ArrowUp, Braces, Play, Plus, RotateCcw, Save, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { SizePicker } from '../../components/Sizes.tsx';
import { InputChoice, runCount } from '../../components/TesterRun.tsx';
import { Badge, Button, Callout, EmptyState, Field, Panel } from '../../components/ui.tsx';
import { api } from '../../lib/api.ts';
import { fromHere } from '../../lib/origin.ts';
import { slugify } from '../../lib/format.ts';
import { useAction, useEnvState, useWorkspace } from '../../lib/queries.ts';

export function PlanEditorView() {
  const { planId } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: ws } = useWorkspace();
  const { data: env } = useEnvState();
  const saved = planId ? ws?.checks.find((c) => c.id === planId) : undefined;
  const [name, setName] = useState('');
  const [routines, setRoutines] = useState<string[]>([]);
  const [sizes, setSizes] = useState<string[]>([]);
  const [by, setBy] = useState<RunInput>('click');
  const [detail, setDetail] = useState<'compact' | 'full'>('compact');
  const [accessibility, setAccessibility] = useState(true);
  const [shared, setShared] = useState<RoutineInput[]>([]);
  const [loaded, setLoaded] = useState(false);

  // A saved test plan as it is; a new one with the project's sizes and input.
  useEffect(() => {
    if (!ws || loaded) return;
    if (planId && !saved) return;
    setName(saved?.name ?? '');
    setRoutines(saved ? saved.routines.map((r) => (typeof r === 'string' ? r : r.routine)) : []);
    setSizes(saved?.devices ?? routineSizes(undefined, ws.devices));
    setBy(saved?.by ?? 'click');
    setDetail(saved?.detail ?? 'compact');
    setAccessibility(saved?.accessibility ?? true);
    setShared(saved?.inputs ?? []);
    setLoaded(true);
  }, [ws, saved, planId, loaded]);

  const save = useAction(
    async () => {
      if (!name.trim()) throw new Error('Give the test plan a name first.');
      if (!routines.length) throw new Error('Add at least one routine.');
      if (!sizes.length) throw new Error('Pick at least one size.');
      const id = saved?.id ?? freeId(slugify(name) || 'plan', ws!.checks.map((c) => c.id));
      const check: CheckInput = { id, name: name.trim(), routines, devices: sizes, by, detail, accessibility, variants: true, ...(shared.length ? { inputs: shared } : {}) };
      const result = await api.saveCheck(check);
      await qc.invalidateQueries({ queryKey: ['workspace'] });
      return result;
    },
    { success: 'Test plan saved' },
  );
  const run = useAction(api.createCheckRun);
  const archive = useAction(api.archiveCheck, { success: 'Test plan archived' });

  if (!ws || !loaded) return null;
  if (planId && !saved) {
    return (
      <div className="page">
        <Callout tone="err" icon={TriangleAlert}>
          There's no test plan "{planId}". <Link to="/plans">Test plans</Link>
        </Callout>
      </div>
    );
  }

  const picked = routines.map((id) => ws.routines.find((r) => r.id === id)).filter((r): r is RoutineInfo => !!r);
  const available = ws.routines.filter((r) => !routines.includes(r.id));
  const dirty =
    !saved ||
    JSON.stringify([name, routines, sizes, by, detail, accessibility, shared]) !==
      JSON.stringify([saved.name, saved.routines.map((r) => (typeof r === 'string' ? r : r.routine)), saved.devices, saved.by, saved.detail, saved.accessibility, saved.inputs ?? []]);
  const count = runCount(ws, picked, sizes, by);
  const siteInUse = env?.status === 'running';
  const move = (i: number, by: number) => {
    const j = i + by;
    if (j < 0 || j >= routines.length) return;
    const next = [...routines];
    [next[i], next[j]] = [next[j]!, next[i]!];
    setRoutines(next);
  };
  /** Saved first when changed (a failed save says why, as a toast). */
  const startRun = async () => {
    const plan = dirty ? await save.mutateAsync([]).catch(() => undefined) : saved;
    if (!plan) return;
    if (!saved) navigate(`/plans/${plan.id}`, { replace: true });
    run.mutate([{ checkId: plan.id }], { onSuccess: (r) => navigate(`/results/${r.id}`, fromHere(`/plans/${plan.id}`)) });
  };

  return (
    <div className="page">
      <header className="results-head">
        <Link to="/plans" className="path-head__back" title="Back to test plans">
          <ArrowLeft size={16} />
        </Link>
        <input className="input editor-name grow" placeholder="Name this test plan, e.g. Messages arrive" value={name} onChange={(e) => setName(e.target.value)} aria-label="Test plan name" />
        {dirty ? <Badge tone="warn">Unsaved</Badge> : <Badge tone="ok">Saved</Badge>}
        {saved && (
          <Button variant="ghost" size="sm" icon={Archive} loading={archive.isPending} onClick={() => archive.mutate([saved.id], { onSuccess: () => navigate('/plans') })} title="Hide this test plan without deleting it">
            Archive
          </Button>
        )}
        <Button variant="primary" icon={Save} onClick={() => save.mutate([], { onSuccess: (q) => !saved && navigate(`/plans/${q.id}`, { replace: true }) })} loading={save.isPending} disabled={!dirty}>
          Save
        </Button>
        <Button icon={Play} onClick={() => void startRun()} disabled={!siteInUse || !routines.length || !sizes.length} loading={run.isPending} title={siteInUse ? (dirty ? 'Save and run' : 'Run it now') : 'Pick a site first'}>
          Run
        </Button>
      </header>

      <Panel title="Routines, in order" padded={false}>
        {picked.length === 0 ? (
          <EmptyState icon={Plus} title="No routines yet">
            Add them below, in the order they run: a routine that checks something comes after the one that made it.
          </EmptyState>
        ) : (
          <ol className="queue-list">
            {picked.map((r, i) => (
              <li key={r.id} className="queue-item">
                <span className="queue-item__num">{i + 1}</span>
                <span className="item-title grow">{r.name}</span>
                {r.variants ? <Badge tone="accent">{r.variants + 1} variants</Badge> : null}
                <Button variant="ghost" size="sm" icon={ArrowUp} onClick={() => move(i, -1)} title="Earlier" />
                <Button variant="ghost" size="sm" icon={ArrowDown} onClick={() => move(i, 1)} title="Later" />
                <Button variant="ghost" size="sm" icon={Trash2} onClick={() => setRoutines(routines.filter((x) => x !== r.id))} title="Take it out of the test plan" />
              </li>
            ))}
          </ol>
        )}
        {available.length > 0 && (
          <div className="panel__body queue-add">
            <select
              className="select"
              value=""
              onChange={(e) => e.target.value && setRoutines([...routines, e.target.value])}
              aria-label="Add a routine"
            >
              <option value="">Add a routine…</option>
              {available.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>
        )}
      </Panel>

      <SharedValues routines={picked} shared={shared} onChange={setShared} />

      <Panel title="Where and how">
        <div className="stack">
          <SizePicker devices={ws.devices} value={sizes} onChange={setSizes} />
          <Field label="Input">
            <InputChoice value={by} onChange={setBy} />
          </Field>
          <Field label="What runs keep">
            <select className="select" value={detail} onChange={(e) => setDetail(e.target.value as 'compact' | 'full')}>
              <option value="compact">Compact: every step's page (opens exactly in the path), no screen recording (~5× smaller)</option>
              <option value="full">Full: the screen recording too (as a routine run on its own)</option>
            </select>
          </Field>
          <label className="row" style={{ gap: 8 }} title="Notes on the Accessibility tab; a run never fails for them">
            <input type="checkbox" checked={accessibility} onChange={(e) => setAccessibility(e.target.checked)} /> Check every screen's accessibility (WCAG 2 A/AA, keyboard, headings)
          </label>
          <p className="faint project-help">{picked.length ? `${count.text}.` : 'Every routine runs as each of its variants (the default and the ones you made), on these sizes.'}</p>
        </div>
      </Panel>
    </div>
  );
}

/**
 * The values the test plan's routines have, by name: the same name means the
 * same value in a test run ({run} too), so what one routine sends, a later
 * one finds. The test plan can set a value for all of them.
 */
function SharedValues({ routines, shared, onChange }: { routines: RoutineInfo[]; shared: RoutineInput[]; onChange: (inputs: RoutineInput[]) => void }) {
  const byName = useMemo(() => {
    const map = new Map<string, { routine: string; value: string }[]>();
    for (const r of routines) for (const i of r.inputs ?? []) map.set(i.name, [...(map.get(i.name) ?? []), { routine: r.name, value: i.value }]);
    return map;
  }, [routines]);
  if (byName.size === 0) return null;
  const set = (name: string, value: string | undefined) =>
    onChange(value === undefined ? shared.filter((s) => s.name !== name) : [...shared.filter((s) => s.name !== name), { name, value }]);
  return (
    <Panel title="Variables the routines share" padded={false}>
      <table className="table">
        <tbody>
          {[...byName].map(([name, uses]) => {
            const own = shared.find((s) => s.name === name);
            const differ = new Set(uses.map((u) => u.value)).size > 1;
            return (
              <tr key={name}>
                <td className="project-cell-name">
                  <Braces size={13} /> {name}
                </td>
                <td className="grow">
                  <input
                    className="input input--sm mono"
                    value={own?.value ?? uses[0]!.value}
                    onChange={(e) => set(name, e.target.value)}
                    aria-label={`The value ${name}`}
                  />
                  <div className="faint queue-value-uses">
                    {uses.map((u) => u.routine).join(', ')}
                    {!own && differ && (
                      <span className="queue-value-warn">
                        {' '}
                        · they have different values ({uses.map((u) => u.value).join(' / ')}): set one here so they match
                      </span>
                    )}
                  </div>
                </td>
                <td className="project-cell-actions">
                  {own && <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => set(name, undefined)} title="Use each routine's own value again" />}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="faint project-help queue-help">
        In a test run, a variable with the same name is the same in every routine, <code>{'{run}'}</code> included: what the first routine sends with “Invoice {'{run}'}”, a later one finds.
      </p>
    </Panel>
  );
}

function freeId(base: string, taken: string[]): string {
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}
