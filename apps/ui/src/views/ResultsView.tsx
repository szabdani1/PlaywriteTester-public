// The results of a tester's run (one routine, or a test plan): per routine, a
// grid of its variants (the default, then each one made) by size and
// input; each cell its result and its last picture, opening the run's path.
import { changeLabel, readableError, type CheckRunInfo, type CheckRunItem, type FlowConfig, type RunInfo, type RunTest, type WorkspaceSnapshot } from '@pwt/shared';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, CircleCheck, CircleSlash, CircleX, Clock, LoaderCircle, Square, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import { checkTone } from '../components/Checks.tsx';
import { Badge, Button, Callout, cx, EmptyState, Panel, StatusDot } from '../components/ui.tsx';
import { api } from '../lib/api.ts';
import { backTo } from '../lib/origin.ts';
import { testRunProgress, relativeTime, timeSpan } from '../lib/format.ts';
import { useAction, useCheckRun, useCheckRunRuns, useWorkspace } from '../lib/queries.ts';

const INPUT_WORD = { mouse: 'click', touch: 'tap', keyboard: 'keyboard' } as const;

export function ResultsView() {
  const { id = '' } = useParams();
  const location = useLocation();
  const { data: record, error } = useCheckRun(id);
  const { data: runs = [] } = useCheckRunRuns(id);
  const { data: ws } = useWorkspace();
  const cancel = useAction(api.cancelCheckRun);
  if (error) {
    return (
      <div className="page">
        <Callout tone="err" icon={CircleX}>
          {(error as Error).message}
        </Callout>
      </div>
    );
  }
  if (!record || !ws) return null;
  const back = backTo(record.id, location.state, record.checkId ? '/plans' : '/routines');
  const tone = checkTone(record.status);
  const done = record.items.filter((i) => !['pending', 'running', 'resetting'].includes(i.status)).length;
  const running = record.status === 'running' || record.status === 'waiting';
  const routineIds = [...new Set(record.items.map((i) => i.routineId))];
  const runOf = (item?: CheckRunItem) => (item?.runId ? runs.find((r) => r.id === item.runId) : undefined);
  const values = Object.entries(routineIds.map((r) => runOf(record.items.find((i) => i.routineId === r && i.runId))?.inputs ?? {}).reduce((all, v) => ({ ...all, ...v }), {}));

  return (
    <div className="page page--wide">
      <header className="results-head">
        <Link to={back.to} className="path-head__back" title={`Back to ${back.label}`} aria-label={`Back to ${back.label}`}>
          <ArrowLeft size={16} />
        </Link>
        <div className="grow">
          <h1 className="page-header__title">{record.checkName}</h1>
          <p className="page-header__sub">
            {relativeTime(record.createdAt)}
            {record.envId && ` · on ${ws.environments.find((e) => e.id === record.envId)?.name ?? record.envId}`}
            {!running && ` · ${done} of ${record.items.length} run${record.items.length === 1 ? '' : 's'} done`}
          </p>
        </div>
        <Badge tone={tone.tone}>
          {running && <LoaderCircle size={12} className="spin" />} {tone.label}
        </Badge>
        {running && (
          <Button size="sm" variant="danger" icon={Square} onClick={() => cancel.mutate([record.id])} loading={cancel.isPending}>
            Stop
          </Button>
        )}
      </header>
      {running && <Progress record={record} runs={runs} />}
      {record.note && (
        <Callout tone={record.status === 'error' ? 'err' : 'info'} icon={TriangleAlert}>
          {record.note}
        </Callout>
      )}
      {values.length > 0 && (
        <p className="results-values">
          Variables:{' '}
          {values.map(([name, value], i) => (
            <span key={name}>
              {i > 0 && ' · '}
              <strong>{name}</strong> = <span className="mono">{value}</span>
            </span>
          ))}
        </p>
      )}
      {routineIds.length === 0 ? (
        <EmptyState icon={Clock} title="Waiting to start" />
      ) : (
        routineIds.map((routineId) => <RoutineGrid key={routineId} record={record} routineId={routineId} runs={runs} ws={ws} />)
      )}
      {!running && record.problems.length > 0 && (
        <Panel title="What to look at" padded={false}>
          <ul className="results-problems">
            {record.problems.map((p, i) => (
              <li key={i} className={cx('results-problem', `results-problem--${p.severity}`)}>
                {p.severity === 'fail' ? <CircleX size={14} /> : <TriangleAlert size={14} />}
                <div className="grow">
                  <div>
                    {p.routineName && <strong>{p.routineName}</strong>}
                    {p.variant && <span className="faint"> · variant “{p.variant}”</span>}
                    {p.devices?.length ? <span className="faint"> · {p.devices.join(', ')}</span> : null}
                  </div>
                  <div>{p.message}</div>
                  {p.detail && <div className="faint">{p.detail}</div>}
                </div>
                {p.runId && (
                  <Link to={`/runs/${p.runId}`} className="faint">
                    Run
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}

/** One routine: its variants down (it's done when all have run), the sizes (with the input) across. */
function RoutineGrid({ record, routineId, runs, ws }: { record: CheckRunInfo; routineId: string; runs: RunInfo[]; ws: WorkspaceSnapshot }) {
  const routine = ws.routines.find((r) => r.id === routineId);
  const { data: flow } = useQuery<FlowConfig>({ queryKey: ['flow', routine?.flowId], queryFn: () => api.flow(routine!.flowId!), enabled: !!routine?.flowId, staleTime: 30_000 });
  const items = record.items.filter((i) => i.routineId === routineId);
  const name = items[0]?.routineName ?? routineId;
  const variants = [undefined, ...[...new Map(items.flatMap((i) => (i.variant ? [[i.variant.id, i.variant] as const] : []))).values()]];
  const columns = record.passes.flatMap((pass, p) => pass.devices.map((deviceId) => ({ p, deviceId, input: pass.input })));
  const rowItems = (id: string) => items.filter((i) => (i.variant?.id ?? '') === id);
  const finished = (i: CheckRunItem) => !['pending', 'running', 'resetting'].includes(i.status);
  const passedRows = variants.filter((v) => rowItems(v?.id ?? '').every((i) => i.status === 'passed')).length;
  const doneRows = variants.filter((v) => rowItems(v?.id ?? '').every(finished)).length;
  return (
    <Panel
      title={name}
      actions={
        <span className="row" style={{ gap: 10 }}>
          {variants.length > 1 && (
            <Badge tone={doneRows < variants.length ? 'neutral' : passedRows === variants.length ? 'ok' : 'err'} title="The routine is done when all its variants have run">
              {doneRows < variants.length ? `${doneRows} of ${variants.length} variants run` : `${passedRows} of ${variants.length} variants passed`}
            </Badge>
          )}
          {routine?.flowId && (
            <Link to={`/routines/flow/${routine.flowId}`} className="faint">
              Edit the routine
            </Link>
          )}
        </span>
      }
      padded={false}
    >
      <div className="table-scroll">
        <table className="table results-grid">
          <thead>
            <tr>
              <th>Variant</th>
              {columns.map((c) => {
                const device = ws.devices.find((d) => d.id === c.deviceId);
                return (
                  <th key={`${c.p}:${c.deviceId}`}>
                    {device?.name ?? c.deviceId}
                    <span className="results-grid__input">{INPUT_WORD[c.input as keyof typeof INPUT_WORD] ?? c.input}</span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {variants.map((variant) => {
              const defined = variant && flow?.variants?.find((v) => v.id === variant.id);
              return (
                <tr key={variant?.id ?? ''}>
                  <th scope="row" className="results-grid__answer">
                    <div>{variant ? variant.name : 'Default'}</div>
                    <div className="faint">{defined ? defined.changes.map((c) => `${c.request} → ${changeLabel(c)}`).join('; ') : variant ? '' : 'as recorded, its own checks'}</div>
                    {defined && defined.expect.length === 0 && <Badge tone="warn">no checks: shows what happened</Badge>}
                  </th>
                  {columns.map((c) => {
                    const item = items.find((i) => i.pass === c.p && (i.variant?.id ?? '') === (variant?.id ?? ''));
                    const run = item?.runId ? runs.find((r) => r.id === item.runId) : undefined;
                    return <Cell key={`${c.p}:${c.deviceId}`} item={item} run={run} deviceId={c.deviceId} answered={!!variant} unchecked={!!defined && defined.expect.length === 0} />;
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

/** One run on one size: its result, its last picture, what the page showed. */
function Cell({ item, run, deviceId, answered, unchecked }: { item?: CheckRunItem; run?: RunInfo; deviceId: string; answered: boolean; unchecked: boolean }) {
  if (!item) return <td className="results-cell results-cell--none">–</td>;
  const device = run?.devices.find((d) => d.device.id === deviceId);
  const test = device?.tests[0];
  const status = device?.status ?? item.status;
  const kind = cellKind(item, status, unchecked);
  const shot = test?.screenshot && run ? api.runFileUrl(run.id, test.screenshot) : undefined;
  const a11y = test?.a11y?.reduce((n, s) => n + s.findings.length, 0) ?? 0;
  const body = (
    <>
      {shot ? <img className="results-cell__shot" src={shot} alt="" loading="lazy" /> : <span className="results-cell__shot results-cell__shot--none" />}
      <div className="results-cell__text">
        <div className="results-cell__head">
          {ICON[kind]}
          <span>{LABEL[kind]}</span>
        </div>
        {/* A variant's run: what the page showed (its pictures show the top of the page). */}
        {answered && test?.endState && <div className="results-cell__note">{shown(test)}</div>}
        {(kind === 'failed' || kind === 'error') && (test?.error || item.error) && <div className="results-cell__note results-cell__note--err">{readableError(test?.error ?? item.error)}</div>}
        {a11y > 0 && <div className="results-cell__note" title="Accessibility issues on its screens (notes): see the Accessibility tab">{a11y} accessibility issue{a11y === 1 ? '' : 's'}</div>}
      </div>
    </>
  );
  return (
    <td className={cx('results-cell', `results-cell--${kind}`)}>
      {run && device ? (
        <Link to={`/runs/${run.id}/path/${deviceId}`} className="results-cell__link" title="Open what it did, step by step">
          {body}
        </Link>
      ) : (
        <div className="results-cell__link">{body}</div>
      )}
    </td>
  );
}

type CellKind = 'passed' | 'failed' | 'running' | 'waiting' | 'skipped' | 'error' | 'shown';

function cellKind(item: CheckRunItem, status: string, unchecked: boolean): CellKind {
  if (item.status === 'pending' || item.status === 'resetting') return 'waiting';
  if (status === 'running' || status === 'pending') return 'running';
  if (item.status === 'error' && status !== 'failed') return 'error';
  if (item.status === 'skipped' || item.status === 'cancelled' || status === 'skipped') return 'skipped';
  if (status === 'passed') return unchecked ? 'shown' : 'passed';
  return 'failed';
}

const ICON: Record<CellKind, React.ReactNode> = {
  passed: <CircleCheck size={14} />,
  failed: <CircleX size={14} />,
  running: <LoaderCircle size={14} className="spin" />,
  waiting: <Clock size={14} />,
  skipped: <CircleSlash size={14} />,
  error: <TriangleAlert size={14} />,
  shown: <StatusDot tone="warn" />,
};
const LABEL: Record<CellKind, string> = { passed: 'Passed', failed: 'Failed', running: 'Running', waiting: 'Waiting', skipped: 'Skipped', error: 'Could not run', shown: 'Not checked' };

/** What the page showed at the end (a variant without checks). */
function shown(test: RunTest): string {
  const end = test.endState!;
  if (end.text < 20) return 'The page was blank';
  if (end.message) return `Showed “${end.message}”`;
  if (end.busy) return 'Still loading (a spinner)';
  return 'Showed no message';
}

/** A running test plan: a bar of its runs done, the one running now and what it's doing, the time so far and about how much is left. */
function Progress({ record, runs }: { record: CheckRunInfo; runs: RunInfo[] }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const p = testRunProgress(record, (id) => runs.find((r) => r.id === id), now);
  const input = p.current ? record.passes[p.current.pass]?.input : undefined;
  return (
    <section className="results-progress" aria-label="Progress">
      <div className="results-progress__line">
        <strong>
          {p.done} of {p.total} runs done
        </strong>
        <span className="faint">
          {timeSpan(p.elapsed)} so far{p.left !== undefined ? ` · about ${timeSpan(p.left)} left` : ''}
        </span>
      </div>
      <div className="results-progress__bar" role="progressbar" aria-valuemin={0} aria-valuemax={p.total} aria-valuenow={p.done}>
        <div className="results-progress__fill" style={{ width: `${p.total ? (p.done / p.total) * 100 : 0}%` }} />
      </div>
      {(p.current || p.doing) && (
        <div className="results-progress__now">
          <LoaderCircle size={13} className="spin" />
          <span>
            {p.current && (
              <>
                <strong>{p.current.routineName}</strong> · {p.current.variant ? p.current.variant.name : 'default'}
                {input ? ` · ${INPUT_WORD[input]}` : ''}
                {p.doing ? ': ' : ''}
              </>
            )}
            {p.doing}
            {p.running > 1 && <span className="faint"> · and {p.running - 1} more running side by side</span>}
          </span>
        </div>
      )}
    </section>
  );
}
