// The tab order: every stop, what a screen reader announces, and what is wrong with it.
import { TAB_ISSUES, type TabStop, type TabWalk } from '@pwt/shared';
import { Keyboard } from 'lucide-react';
import { Badge, Button } from '../ui.tsx';

export function TabOrder({
  walk,
  walking,
  onWalk,
  showOrder,
  onShowOrder,
  onHover,
  onPick,
}: {
  walk?: TabWalk;
  walking: boolean;
  onWalk: () => void;
  showOrder: boolean;
  onShowOrder: (on: boolean) => void;
  onHover: (index?: number) => void;
  onPick: (stop: TabStop) => void;
}) {
  const problems = walk?.stops.filter((s) => s.issues.length).length ?? 0;
  return (
    <div className="stack">
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <Button variant="primary" icon={Keyboard} loading={walking} onClick={onWalk}>
          {walk ? 'Walk again' : 'Walk the tab order'}
        </Button>
        {walk && (
          <label className="a11y__toggle">
            <input type="checkbox" checked={showOrder} onChange={(e) => onShowOrder(e.target.checked)} /> Show on the page
          </label>
        )}
      </div>
      {!walk ? (
        <p className="faint" style={{ margin: 0 }}>
          Presses Tab from the top of the page, like a keyboard user, and lists every stop with what a screen reader says there. It
          flags stops without a name, focus you can’t see, tabindex &gt; 0, controls without a role and keyboard traps.
        </p>
      ) : (
        <>
          <div className="a11y__summary">
            <Badge tone="neutral">{walk.stops.length} stops</Badge>
            {problems > 0 ? <Badge tone="err">{problems} with problems</Badge> : <Badge tone="ok">no problems</Badge>}
            {walk.trapAt !== undefined && <Badge tone="err">keyboard trap at {walk.trapAt + 1}</Badge>}
            {walk.truncated && <Badge tone="warn">stopped after {walk.stops.length}</Badge>}
            {walk.complete && <Badge tone="ok">whole page</Badge>}
          </div>
          <ol className="a11y-list">
            {walk.stops.map((s) => (
              <li key={s.index}>
                <button className="a11y-row" onMouseEnter={() => onHover(s.index)} onMouseLeave={() => onHover(undefined)} onClick={() => onPick(s)}>
                  <span className={`a11y-row__n${s.issues.length ? ' a11y-row__n--issue' : ''}`}>{s.index}</span>
                  <span className="grow a11y-row__text">
                    <span>{s.announcement}</span>
                    <span className="a11y-row__meta">
                      &lt;{s.tag}&gt;{s.tabIndex > 0 ? ` tabindex=${s.tabIndex}` : ''}
                      {s.inFrame ? ' · in a frame' : ''}
                    </span>
                    {s.issues.length > 0 && (
                      <span className="a11y-row__issues">
                        {s.issues.map((i) => (
                          <Badge key={i} tone="err" title={`${TAB_ISSUES[i].help} (WCAG ${TAB_ISSUES[i].wcag})`}>
                            {TAB_ISSUES[i].label}
                          </Badge>
                        ))}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}
