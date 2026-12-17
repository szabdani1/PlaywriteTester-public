// Routines: recorded and code ones, their variants and last results; Run runs
// one on sizes, with an input, and as each of its variants.
import type { CheckRunSummary, RoutineInfo } from '@pwt/shared';
import { Archive, CircleDot, FileCode2, Pencil, Play, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { ArchivedPanel, useArchive } from '../../components/Archive.tsx';
import { checkTone } from '../../components/Checks.tsx';
import { TesterRunDialog } from '../../components/TesterRun.tsx';
import { Badge, Button, EmptyState, PageHeader, Panel, StatusDot } from '../../components/ui.tsx';
import { api } from '../../lib/api.ts';
import { fromHere } from '../../lib/origin.ts';
import { relativeTime } from '../../lib/format.ts';
import { useCheckRuns, useWorkspace } from '../../lib/queries.ts';

export function RoutinesView() {
  const navigate = useNavigate();
  const { data: ws } = useWorkspace();
  const { data: checkRuns = [] } = useCheckRuns();
  const [running, setRunning] = useState<RoutineInfo>();
  const archive = useArchive(api.archiveRoutine);
  const lastResults = useMemo(() => {
    const map = new Map<string, CheckRunSummary>();
    for (const run of checkRuns.filter((r) => r.app === ws?.app.id).sort((a, b) => b.createdAt - a.createdAt)) for (const routineId of run.routineIds) if (!map.has(routineId)) map.set(routineId, run);
    return map;
  }, [checkRuns, ws?.app.id]);
  if (!ws) return null;
  const routines = ws.routines;
  return (
    <div className="page">
      <PageHeader
        title="Routines"
        subtitle="Record one by using the app: who it signs in as, the values it types, and its variants (its requests answered otherwise, each with its own checks)."
        actions={
          <Button variant="primary" icon={Plus} onClick={() => navigate('/routines/new')}>
            New routine
          </Button>
        }
      />
      <Panel title="Routines" padded={false}>
        {routines.length === 0 ? (
          <EmptyState
            icon={CircleDot}
            title="No routines yet"
            action={
              <Button variant="primary" icon={Plus} onClick={() => navigate('/routines/new')}>
                Record your first routine
              </Button>
            }
          >
            Use the app in the built-in browser; every click and input becomes a step.
          </EmptyState>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Routine</th>
                <th className="col-optional">Last results</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {routines.map((r) => {
                const last = lastResults.get(r.id);
                const tone = last && checkTone(last.status);
                return (
                  <tr key={r.id}>
                    <td>
                      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                        {r.kind === 'flow' ? <CircleDot size={14} className="faint" /> : <FileCode2 size={14} className="faint" />}
                        <span className="item-title">{r.name}</span>
                        {r.kind === 'spec' && <Badge>Code</Badge>}
                        {r.variants ? <Badge tone="accent" title="Its variants, each run too: the routine is done when all have run">{r.variants + 1} variants</Badge> : null}
                      </div>
                      {r.kind === 'flow' && (
                        <div className="faint" style={{ fontSize: 'var(--text-xs)', marginLeft: 22 }}>
                          {r.stepCount} step{r.stepCount === 1 ? '' : 's'}
                        </div>
                      )}
                    </td>
                    <td className="col-optional" style={{ whiteSpace: 'nowrap' }}>
                      {last && tone ? (
                        <Link to={`/results/${last.id}`} {...fromHere('/routines')} className="row" style={{ color: 'inherit' }}>
                          <StatusDot tone={tone.tone} pulse={tone.pulse} />
                          {tone.label}
                          <span className="faint">· {relativeTime(last.createdAt)}</span>
                        </Link>
                      ) : (
                        <span className="faint">Not run yet</span>
                      )}
                    </td>
                    <td className="cell-actions">
                      <Button size="sm" variant="ghost" icon={Archive} onClick={() => archive.mutate([r.id])} title="Archive: hide it without deleting (restore it from Archived)" aria-label={`Archive ${r.name}`} />{' '}
                      {r.kind === 'flow' && (
                        <Button size="sm" variant="ghost" icon={Pencil} onClick={() => navigate(`/routines/flow/${r.flowId}`)}>
                          Edit
                        </Button>
                      )}{' '}
                      <Button size="sm" variant="primary" icon={Play} onClick={() => setRunning(r)}>
                        Run…
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Panel>
      <ArchivedPanel items={(ws.archived ?? []).filter((a) => a.kind !== 'check')} what="routines" />
      {running && <TesterRunDialog routine={running} ws={ws} onClose={() => setRunning(undefined)} />}
    </div>
  );
}
