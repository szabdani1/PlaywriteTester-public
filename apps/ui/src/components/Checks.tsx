// Test runs as several pages show them: their status, and what a run's page
// did unasked.
import type { CheckProblem, CheckStatus, InvariantFinding } from '@pwt/shared';
import { Bug, CircleAlert, CircleX, Hand, MessageSquareWarning, Unplug, type LucideIcon } from 'lucide-react';
import { Link } from 'react-router';
import type { Tone } from '../lib/format.ts';

export function checkTone(status: CheckStatus): { tone: Tone; pulse: boolean; label: string } {
  switch (status) {
    case 'waiting':
      return { tone: 'info', pulse: true, label: 'Waiting' };
    case 'running':
      return { tone: 'info', pulse: true, label: 'Running' };
    case 'passed':
      return { tone: 'ok', pulse: false, label: 'Passed' };
    case 'warning':
      return { tone: 'warn', pulse: false, label: 'Passed with notes' };
    case 'failed':
      return { tone: 'err', pulse: false, label: 'Failed' };
    case 'error':
      return { tone: 'err', pulse: false, label: 'Could not run' };
    case 'cancelled':
      return { tone: 'neutral', pulse: false, label: 'Cancelled' };
  }
}

const KIND: Record<CheckProblem['kind'], { label: string; icon: LucideIcon }> = {
  run: { label: 'Routine failed', icon: CircleX },
  pageError: { label: 'Page error', icon: Bug },
  consoleError: { label: 'Console error', icon: MessageSquareWarning },
  failedRequest: { label: 'Failed request', icon: Unplug },
  clientError: { label: 'Request rejected (4xx)', icon: CircleAlert },
  touch: { label: 'Touch', icon: Hand },
};

/** Problems: failures first, each with where it happened and a link to the run. */
function ProblemList({ problems }: { problems: CheckProblem[] }) {
  return (
    <ul className="problems">
      {problems.map((p, i) => {
        const kind = KIND[p.kind];
        const Icon = kind.icon;
        return (
          <li key={i} className={`problem problem--${p.severity}`}>
            <Icon size={15} className="problem__icon" />
            <div className="problem__body">
              <div className="problem__message">{p.message}</div>
              <div className="problem__meta">
                <span>{kind.label}</span>
                {p.routineName && <span>{p.routineName}</span>}
                {p.variant && <span>variant “{p.variant}”</span>}
                {p.devices?.length ? <span>{p.devices.join(', ')}</span> : null}
                {p.input && <span>{p.input === 'keyboard' ? 'keyboard only' : 'by touch'}</span>}
                {p.count && p.count > 1 ? <span>×{p.count}</span> : null}
                {p.detail && <span className="problem__detail">{p.detail}</span>}
                {p.runId && <Link to={`/runs/${p.runId}`}>Open the run</Link>}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** What a test's page did unasked (run page). */
export function FindingList({ findings }: { findings: InvariantFinding[] }) {
  if (findings.length === 0) return null;
  return (
    <div className="findings">
      <div className="findings__title">
        Found while it ran <span className="faint">({findings.length})</span>
      </div>
      <ProblemList
        problems={findings.map((f) => ({
          severity: f.level,
          kind: f.kind,
          message: f.message,
          count: f.count,
          ...(f.url || f.detail ? { detail: [f.url && `on ${f.url}`, f.detail].filter(Boolean).join(' · ') } : {}),
        }))}
      />
    </div>
  );
}
