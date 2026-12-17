// Test plans: routines in order, sharing values, run together on the sizes and
// with the input each test plan picks, as all its variants; their last results.
import type { CheckRunSummary } from '@pwt/shared';
import { ListOrdered, Pencil, Play, Plus } from 'lucide-react';
import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router';
import { ArchivedPanel } from '../../components/Archive.tsx';
import { checkTone } from '../../components/Checks.tsx';
import { Badge, Button, EmptyState, PageHeader, Panel, StatusDot } from '../../components/ui.tsx';
import { api } from '../../lib/api.ts';
import { fromHere } from '../../lib/origin.ts';
import { relativeTime } from '../../lib/format.ts';
import { useAction, useCheckRuns, useEnvState, useWorkspace } from '../../lib/queries.ts';

const BY = { click: 'click / tap', keyboard: 'keyboard', both: 'click / tap and keyboard' };

export function PlansView() {
  const navigate = useNavigate();
  const { data: ws } = useWorkspace();
  const { data: env } = useEnvState();
  const { data: records = [] } = useCheckRuns();
  const run = useAction(api.createCheckRun);
  const last = useMemo(() => {
    const map = new Map<string, CheckRunSummary>();
    for (const r of records.filter((r) => r.app === ws?.app.id).sort((a, b) => b.createdAt - a.createdAt)) if (r.checkId && !map.has(r.checkId)) map.set(r.checkId, r);
    return map;
  }, [records, ws?.app.id]);
  if (!ws) return null;
  const plans = ws.checks;
  const siteInUse = env?.status === 'running';
  return (
    <div className="page">
      <PageHeader
        title="Test plans"
        subtitle="Routines in order, run together: a later one can check what an earlier one did (they share their variables, and {run})."
        actions={
          <Button variant="primary" icon={Plus} onClick={() => navigate('/plans/new')}>
            New test plan
          </Button>
        }
      />
      <Panel title="Test plans" padded={false}>
        {plans.length === 0 ? (
          <EmptyState
            icon={ListOrdered}
            title="No test plans yet"
            action={
              <Button variant="primary" icon={Plus} onClick={() => navigate('/plans/new')}>
                Make a test plan
              </Button>
            }
          >
            Put routines in order (one sends a message, the next one checks it arrived) and run them together, on the sizes you pick.
          </EmptyState>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Test plan</th>
                <th className="col-optional">Last results</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {plans.map((q) => {
                const latest = last.get(q.id);
                const tone = latest && checkTone(latest.status);
                return (
                  <tr key={q.id}>
                    <td>
                      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                        <ListOrdered size={14} className="faint" />
                        <span className="item-title">{q.name}</span>
                        <Badge>
                          {q.routines.length} routine{q.routines.length === 1 ? '' : 's'}
                        </Badge>
                      </div>
                      <div className="faint" style={{ fontSize: 'var(--text-xs)', marginLeft: 22 }}>
                        {q.devices.map((d) => ws.devices.find((x) => x.id === d)?.name ?? d).join(', ')} · {BY[q.by!]}
                      </div>
                    </td>
                    <td className="col-optional" style={{ whiteSpace: 'nowrap' }}>
                      {latest && tone ? (
                        <Link to={`/results/${latest.id}`} {...fromHere('/plans')} className="row" style={{ color: 'inherit' }}>
                          <StatusDot tone={tone.tone} pulse={tone.pulse} />
                          {tone.label}
                          {latest.status === 'running' ? (
                            <span className="faint">
                              · {latest.done} of {latest.total}
                              {latest.now ? ` · ${latest.now.routineName}${latest.now.variant ? ` (${latest.now.variant})` : ''}` : ''}
                            </span>
                          ) : (
                            <span className="faint">· {relativeTime(latest.createdAt)}</span>
                          )}
                        </Link>
                      ) : (
                        <span className="faint">Not run yet</span>
                      )}
                    </td>
                    <td className="cell-actions">
                      <Button size="sm" variant="ghost" icon={Pencil} onClick={() => navigate(`/plans/${q.id}`)}>
                        Edit
                      </Button>{' '}
                      <Button
                        size="sm"
                        variant="primary"
                        icon={Play}
                        disabled={!siteInUse}
                        title={siteInUse ? 'Run it now' : 'Pick a site first'}
                        loading={run.isPending && run.variables?.[0].checkId === q.id}
                        onClick={() => run.mutate([{ checkId: q.id }], { onSuccess: (r) => navigate(`/results/${r.id}`, fromHere('/plans')) })}
                      >
                        Run
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Panel>
      <ArchivedPanel items={(ws.archived ?? []).filter((a) => a.kind === 'check')} what="test plans" />
    </div>
  );
}
