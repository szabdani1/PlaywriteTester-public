// History: the picked app's past routine runs and test runs, newest first,
// with their result, site, time and counts; each opens its results.
import type { CheckRunSummary } from '@pwt/shared';
import { History, ListOrdered, Play, Trash2 } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { checkTone } from '../components/Checks.tsx';
import { ConfirmDialog } from '../components/Modal.tsx';
import { Badge, Button, EmptyState, PageHeader, Panel, StatusDot } from '../components/ui.tsx';
import { api } from '../lib/api.ts';
import { relativeTime, timeSpan } from '../lib/format.ts';
import { fromHere } from '../lib/origin.ts';
import { useAction, useCheckRuns, useWorkspace } from '../lib/queries.ts';

const PAGE = 50;
type Kind = 'all' | 'plan' | 'routine';
type Outcome = 'all' | 'failed' | 'passed';

/** A test run of a saved test plan, or a routine run on its own (Run… on a routine: a test run of its own, not saved). */
const kindOf = (r: CheckRunSummary): 'plan' | 'routine' => (r.checkId ? 'plan' : 'routine');

export function HistoryView() {
  const navigate = useNavigate();
  const { data: ws } = useWorkspace();
  const { data: records = [] } = useCheckRuns();
  const [kind, setKind] = useState<Kind>('all');
  const [outcome, setOutcome] = useState<Outcome>('all');
  const [search, setSearch] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [removing, setRemoving] = useState<CheckRunSummary>();
  const qc = useQueryClient();
  const remove = useAction(api.deleteCheckRun, { success: 'Deleted' });

  const mine = useMemo(() => records.filter((r) => r.app === ws?.app.id), [records, ws?.app.id]);
  const list = useMemo(() => {
    const words = search.trim().toLowerCase();
    return mine.filter(
      (r) =>
        (kind === 'all' || kindOf(r) === kind) &&
        (outcome === 'all' || (outcome === 'failed' ? ['failed', 'error'].includes(r.status) : ['passed', 'warning'].includes(r.status))) &&
        (!words || r.checkName.toLowerCase().includes(words)),
    );
  }, [mine, kind, outcome, search]);

  if (!ws) return null;
  const siteName = (id: string | null) => (id ? (ws.environments.find((e) => e.id === id)?.name ?? id) : '');

  return (
    <div className="page">
      <PageHeader title="History" subtitle={`Every routine run and test run of ${ws.app.name}, newest first. Nothing is deleted unless you delete it.`} />
      <Panel
        title={`${list.length} run${list.length === 1 ? '' : 's'}`}
        padded={false}
        actions={
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Choice value={kind} onChange={setKind} options={{ all: 'All', plan: 'Test plans', routine: 'Routines' }} label="Kind" />
            <Choice value={outcome} onChange={setOutcome} options={{ all: 'Any result', failed: 'Failed', passed: 'Passed' }} label="Result" />
            <input className="input" type="search" placeholder="Name…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search by name" style={{ width: 160 }} />
          </div>
        }
      >
        {list.length === 0 ? (
          <EmptyState icon={History} title={mine.length ? 'Nothing matches' : 'No runs yet'}>
            {mine.length ? 'Change the filters above.' : 'Run a routine (Routines → Run…) or a test plan (Test plans → Run): every run shows up here.'}
          </EmptyState>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Result</th>
                <th>Name</th>
                <th className="col-optional">Site</th>
                <th>When</th>
                <th className="col-optional">Took</th>
                <th>Runs</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.slice(0, shown).map((r) => {
                const tone = checkTone(r.status);
                const running = r.status === 'running' || r.status === 'waiting';
                return (
                  <tr key={r.id} onClick={() => navigate(`/results/${r.id}`, fromHere('/history'))} style={{ cursor: 'pointer' }} title="Open its results">
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <span className="row">
                        <StatusDot tone={tone.tone} pulse={tone.pulse} />
                        {tone.label}
                      </span>
                    </td>
                    <td>
                      <span className="row" style={{ gap: 8 }}>
                        {kindOf(r) === 'plan' ? <ListOrdered size={14} className="faint" /> : <Play size={14} className="faint" />}
                        <span className="item-title">{r.checkName}</span>
                        <Badge>{kindOf(r) === 'plan' ? 'Test plan' : 'Routine'}</Badge>
                      </span>
                    </td>
                    <td className="col-optional">{siteName(r.envId)}</td>
                    <td style={{ whiteSpace: 'nowrap' }} title={new Date(r.createdAt).toLocaleString()}>
                      {relativeTime(r.createdAt)}
                    </td>
                    <td className="col-optional faint" style={{ whiteSpace: 'nowrap' }}>
                      {r.startedAt && r.endedAt ? timeSpan(r.endedAt - r.startedAt) : running ? 'running' : ''}
                    </td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {r.done} of {r.total}
                      {r.failed > 0 && <span className="tone-text-err"> · {r.failed} failed</span>}
                    </td>
                    <td className="cell-actions" onClick={(e) => e.stopPropagation()}>
                      <Button size="sm" variant="ghost" icon={Trash2} disabled={running} onClick={() => setRemoving(r)} title={running ? 'Still running' : 'Delete it and its runs'} aria-label={`Delete ${r.checkName}`} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {list.length > shown && (
          <div className="row" style={{ justifyContent: 'center', padding: 12 }}>
            <Button size="sm" onClick={() => setShown(shown + PAGE)}>
              Show {Math.min(PAGE, list.length - shown)} more
            </Button>
          </div>
        )}
      </Panel>
      {removing && (
        <ConfirmDialog
          title={`Delete “${removing.checkName}”?`}
          confirm="Delete"
          danger
          icon={Trash2}
          busy={remove.isPending}
          onClose={() => setRemoving(undefined)}
          onConfirm={() => remove.mutate([removing.id, true], { onSuccess: () => (setRemoving(undefined), void qc.invalidateQueries({ queryKey: ['checkRuns'] })) })}
        >
          Its {removing.total} run{removing.total === 1 ? '' : 's'} (pictures, traces, paths) are deleted too. This can't be undone.
        </ConfirmDialog>
      )}
    </div>
  );
}

function Choice<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: Record<T, string>; label: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {(Object.keys(options) as T[]).map((k) => (
        <button key={k} type="button" role="radio" className="segmented__item" aria-checked={value === k} onClick={() => onChange(k)}>
          {options[k]}
        </button>
      ))}
    </div>
  );
}
