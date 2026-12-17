// The accessibility audit's issues (axe-core and the tab walk), by impact.
import { type A11yAudit, type A11yFinding, type TabWalk } from '@pwt/shared';
import { Accessibility, ArrowRight, ScanSearch, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api.ts';
import type { Tone } from '../../lib/format.ts';
import { useAction } from '../../lib/queries.ts';
import { Badge, Button, Callout } from '../ui.tsx';

const IMPACT: Record<A11yFinding['impact'], Tone> = { critical: 'err', serious: 'err', moderate: 'warn', minor: 'neutral' };

const SOURCE: Record<A11yFinding['source'], string> = { axe: 'axe', 'tab-walk': 'keyboard', reading: 'structure', pointer: 'keyboard', layout: 'layout' };

export function Issues({ sessionId, url, walk, onPick }: { sessionId: string; url?: string; walk?: TabWalk; onPick: (target: { locator?: string; css?: string }, label: string) => void }) {
  const [audit, setAudit] = useState<A11yAudit>();
  const run = useAction(api.a11yAudit);
  useEffect(() => setAudit(undefined), [url]);
  const keyboard = walk?.stops.filter((s) => s.issues.length).length ?? 0;
  return (
    <div className="stack">
      <div className="row">
        <Button variant="primary" icon={ScanSearch} loading={run.isPending} onClick={() => run.mutate([sessionId], { onSuccess: setAudit })}>
          {audit ? 'Check again' : 'Check the page'}
        </Button>
        {audit && (
          <span className="faint" style={{ fontSize: 'var(--text-sm)' }}>
            {audit.findings.length} problems · {audit.passed} rules passed · {audit.needsReview} to check by hand
          </span>
        )}
      </div>
      {!audit && (
        <p className="faint" style={{ margin: 0 }}>
          Checks the page as it is now against WCAG 2 A and AA (axe-core), plus things only a person or a keyboard notices: controls you
          can only click with a mouse, heading levels that skip, links that say the same but go elsewhere.
        </p>
      )}
      {keyboard > 0 && (
        <Callout tone="warn" icon={TriangleAlert}>
          The tab order has {keyboard} stop{keyboard === 1 ? '' : 's'} with problems: see Tab order.
        </Callout>
      )}
      {audit?.findings.length === 0 && (
        <Callout tone="ok" icon={Accessibility}>
          No problems found on this page. Automatic checks find about a third of real problems: tab through it, and read it with the
          Screen reader tab.
        </Callout>
      )}
      <ul className="a11y-findings">
        {audit?.findings.map((f) => (
          <li key={`${f.source}:${f.id}`} className="a11y-finding">
            <div className="a11y-finding__head">
              <Badge tone={IMPACT[f.impact]}>{f.impact}</Badge>
              <span className="grow a11y-finding__help">{f.help}</span>
            </div>
            <div className="a11y-finding__meta">
              <span>{SOURCE[f.source]}</span>
              {f.wcag.map((w) => (
                <span key={w}>{w}</span>
              ))}
              {f.helpUrl && (
                <a href={f.helpUrl} target="_blank" rel="noreferrer">
                  How to fix <ArrowRight size={11} />
                </a>
              )}
            </div>
            {f.nodes.length > 0 && (
              <ul className="a11y-finding__nodes">
                {f.nodes.slice(0, 12).map((n, i) => {
                  const target = n.css ? { css: n.css } : n.locator ? { locator: n.locator } : undefined;
                  return (
                    <li key={i}>
                      <button className="a11y-node" disabled={!target} onClick={() => target && onPick(target, f.id)} title={n.summary ?? n.html}>
                        <span className="mono">{n.label}</span>
                        {n.summary && <span className="faint a11y-node__summary">{firstReason(n.summary)}</span>}
                      </button>
                    </li>
                  );
                })}
                {f.nodes.length > 12 && <li className="faint">and {f.nodes.length - 12} more</li>}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** axe's "Fix any of the following:" lists: the first reason (the rest is in the tooltip). */
function firstReason(summary: string): string {
  const lines = summary.split('\n').map((l) => l.trim()).filter(Boolean);
  return (/^fix (any|all) of the following/i.test(lines[0] ?? '') ? lines[1] : lines[0]) ?? summary;
}
