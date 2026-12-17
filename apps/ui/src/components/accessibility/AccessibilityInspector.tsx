// The accessibility panel next to a live browser: tab order, what a screen
// reader reads, the audit, low vision.
import { DEFAULT_VISION, roleLocator, type A11yFocus, type SessionInfo, type TabStop, type TabWalk, type VisionSettings } from '@pwt/shared';
import { useQuery } from '@tanstack/react-query';
import { AudioLines, Eye, Footprints, ListTree, LoaderCircle, ScanSearch } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api.ts';
import { useAction } from '../../lib/queries.ts';
import { useToast } from '../../lib/toast.tsx';
import { DeviceScreen } from '../DeviceScreen.tsx';
import { Button } from '../ui.tsx';
import { Issues } from './Issues.tsx';
import { ReadingOrder } from './ReadingOrder.tsx';
import { TabOrder } from './TabOrder.tsx';

type Tab = 'tabs' | 'reading' | 'issues';

type Highlight = { x: number; y: number; width: number; height: number; label?: string };

const VISION_LABELS: Record<VisionSettings['deficiency'], string> = {
  none: 'Normal vision',
  blurredVision: 'Blurred vision',
  reducedContrast: 'Low contrast sensitivity',
  achromatopsia: 'No color (achromatopsia)',
  protanopia: 'Red-blind (protanopia)',
  deuteranopia: 'Green-blind (deuteranopia)',
  tritanopia: 'Blue-blind (tritanopia)',
};

// ── one live page ────────────────────────────────────────────────────────

/**
 * The live page as keyboard and screen reader users meet it: the tab order
 * drawn on the screen, what is announced, the reading order, issues, and
 * low-vision simulation. Live shows it in place of network and console.
 */
export function AccessibilityInspector({ session }: { session: SessionInfo }) {
  const toast = useToast();
  const [tab, setTab] = useState<Tab>('tabs');
  const [walk, setWalk] = useState<TabWalk>();
  const [walking, setWalking] = useState(false);
  const [showOrder, setShowOrder] = useState(true);
  const [hovered, setHovered] = useState<number>();
  /** In document coordinates (viewport + scroll when it was found). */
  const [highlight, setHighlight] = useState<Highlight>();
  const [spoken, setSpoken] = useState<string[]>([]);

  const focus = useQuery({
    queryKey: ['a11yFocus', session.id],
    queryFn: () => api.a11yFocus(session.id),
    refetchInterval: walking ? false : 700,
    refetchIntervalInBackground: false,
    retry: false,
  });
  const scroll = focus.data?.scroll ?? { x: 0, y: 0 };

  // The speech log: every time focus lands somewhere new.
  const lastSaid = useRef('');
  const remember = (f: A11yFocus | undefined) => {
    const said = f?.focused?.announcement;
    if (!said || said === lastSaid.current) return;
    lastSaid.current = said;
    setSpoken((s) => [said, ...s].slice(0, 30));
  };
  useEffect(() => remember(focus.data), [focus.data]);

  // Another page: what was found no longer applies.
  const url = focus.data?.url;
  useEffect(() => {
    setWalk(undefined);
    setHighlight(undefined);
  }, [url]);

  const press = async (key: string) => {
    try {
      const f = await api.a11yPress(session.id, key);
      remember(f);
      focus.refetch();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const runWalk = async () => {
    setWalking(true);
    setHighlight(undefined);
    try {
      setWalk(await api.a11yWalk(session.id));
      setShowOrder(true);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setWalking(false);
      void focus.refetch();
    }
  };

  const show = async (target: { locator?: string; css?: string }, label?: string) => {
    try {
      const { box, scroll: s } = await api.a11yLocate(session.id, target);
      setHighlight({ x: box.x + s.x, y: box.y + s.y, width: box.width, height: box.height, ...(label ? { label } : {}) });
      void focus.refetch();
    } catch {
      toast.error('It isn’t on the page any more (the page changed?)');
    }
  };

  const overlay = (scale: number) => (
    <ScreenOverlay
      scale={scale}
      scroll={scroll}
      focusBox={focus.data?.focused?.box}
      stops={showOrder ? (walk?.stops ?? []) : []}
      hovered={hovered}
      highlight={highlight}
    />
  );

  return (
    <div className="a11y__body">
      <section className="a11y__screen">
        <VisionBar session={session} />
        <DeviceScreen streamKey={session.id} device={session.device} interactive overlay={overlay} />
        <div className="a11y__speech" aria-live="polite">
          <AudioLines size={16} className="a11y__speech-icon" />
          <div className="grow">
            <div className="a11y__said" data-testid="spoken">
              {focus.data?.focused ? focus.data.focused.announcement : <span className="faint">Nothing has focus. Press Tab, or click into the page.</span>}
            </div>
            {focus.data?.focused && (
              <div className="faint a11y__said-meta">
                &lt;{focus.data.focused.tag}&gt; · role {focus.data.focused.role}
                {focus.data.focused.inFrame ? ' · inside a frame' : ''}
              </div>
            )}
          </div>
          <div className="a11y__keys" role="group" aria-label="Keyboard">
            <Button size="sm" onClick={() => void press('Shift+Tab')} title="Previous (Shift+Tab)">
              ⇧ Tab
            </Button>
            <Button size="sm" variant="primary" onClick={() => void press('Tab')} title="Next (Tab)">
              Tab
            </Button>
            <Button size="sm" onClick={() => void press('Enter')} title="Enter">
              Enter
            </Button>
            <Button size="sm" onClick={() => void press(' ')} title="Space">
              Space
            </Button>
            <Button size="sm" onClick={() => void press('Escape')} title="Escape">
              Esc
            </Button>
          </div>
        </div>
      </section>

      <aside className="a11y__side">
        <div className="tabs a11y__tabs" role="tablist">
          {(
            [
              ['tabs', 'Tab order', Footprints],
              ['reading', 'Screen reader', ListTree],
              ['issues', 'Issues', ScanSearch],
            ] as const
          ).map(([t, label, Icon]) => (
            <button key={t} role="tab" className="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
              <Icon size={14} /> {label}
            </button>
          ))}
        </div>
        <div className="a11y__panel">
          {tab === 'tabs' && (
            <TabOrder
              walk={walk}
              walking={walking}
              onWalk={() => void runWalk()}
              showOrder={showOrder}
              onShowOrder={setShowOrder}
              onHover={setHovered}
              onPick={(stop) => (stop.css ? void show({ css: stop.css }, `${stop.index}`) : setHighlight(stop.box && { ...stop.box, label: `${stop.index}` }))}
            />
          )}
          {tab === 'reading' && <ReadingOrder sessionId={session.id} url={url} onPick={(item) => void show({ locator: roleLocator(item) }, item.announcement)} />}
          {tab === 'issues' && <Issues sessionId={session.id} url={url} walk={walk} onPick={(t, label) => void show(t, label)} />}
          <SpeechLog spoken={spoken} />
        </div>
      </aside>
    </div>
  );
}

function VisionBar({ session }: { session: SessionInfo }) {
  const set = useAction(api.setVision);
  const v = session.vision ?? DEFAULT_VISION;
  const change = (patch: Partial<VisionSettings>) => set.mutate([session.id, { ...v, ...patch }]);
  return (
    <div className="a11y__vision" role="group" aria-label="Vision simulation">
      <Eye size={15} className="faint" />
      <select className="select select--sm" value={v.deficiency} onChange={(e) => change({ deficiency: e.target.value as VisionSettings['deficiency'] })} aria-label="Vision">
        {Object.entries(VISION_LABELS).map(([k, label]) => (
          <option key={k} value={k}>
            {label}
          </option>
        ))}
      </select>
      <select className="select select--sm" value={String(v.textScale)} onChange={(e) => change({ textScale: Number(e.target.value) as VisionSettings['textScale'] })} aria-label="Text size">
        <option value="1">Text 100 %</option>
        <option value="1.5">Text 150 %</option>
        <option value="2">Text 200 %</option>
      </select>
      <label className="a11y__toggle" title="Windows high contrast mode (forced colors)">
        <input type="checkbox" checked={v.forcedColors} onChange={(e) => change({ forcedColors: e.target.checked })} /> High contrast
      </label>
      <label className="a11y__toggle" title="The user asked for more contrast (prefers-contrast: more)">
        <input type="checkbox" checked={v.moreContrast} onChange={(e) => change({ moreContrast: e.target.checked })} /> More contrast
      </label>
      <label className="a11y__toggle" title="The user asked for less motion (prefers-reduced-motion)">
        <input type="checkbox" checked={v.reducedMotion} onChange={(e) => change({ reducedMotion: e.target.checked })} /> Reduce motion
      </label>
      {set.isPending && <LoaderCircle size={14} className="spin faint" />}
    </div>
  );
}

/** Tab stops, the focused element and a picked element, over the live screen. */
function ScreenOverlay({
  scale,
  scroll,
  focusBox,
  stops,
  hovered,
  highlight,
}: {
  scale: number;
  scroll: { x: number; y: number };
  focusBox?: { x: number; y: number; width: number; height: number };
  stops: TabStop[];
  hovered?: number;
  highlight?: Highlight;
}) {
  const at = (b: { x: number; y: number; width: number; height: number }, doc: boolean) => ({
    left: (b.x - (doc ? scroll.x : 0)) * scale,
    top: (b.y - (doc ? scroll.y : 0)) * scale,
    width: Math.max(b.width * scale, 2),
    height: Math.max(b.height * scale, 2),
  });
  const placed = stops.filter((s) => s.box && s.box.width > 0);
  const centers = placed.map((s) => {
    const p = at(s.box!, true);
    return `${p.left + p.width / 2},${p.top + p.height / 2}`;
  });
  return (
    <div className="a11y-overlay" aria-hidden="true">
      {placed.length > 1 && (
        <svg className="a11y-overlay__path">
          <polyline points={centers.join(' ')} />
        </svg>
      )}
      {placed.map((s) => {
        const p = at(s.box!, true);
        return (
          <div
            key={s.index}
            className={`a11y-stop${s.issues.length ? ' a11y-stop--issue' : ''}${hovered === s.index ? ' a11y-stop--hover' : ''}`}
            style={p}
          >
            <span className="a11y-stop__n">{s.index}</span>
          </div>
        );
      })}
      {focusBox && <div className="a11y-focus" style={at(focusBox, false)} />}
      {highlight && (
        <div className="a11y-highlight" style={at(highlight, true)}>
          {highlight.label && <span className="a11y-highlight__label">{highlight.label}</span>}
        </div>
      )}
    </div>
  );
}

function SpeechLog({ spoken }: { spoken: string[] }) {
  if (spoken.length === 0) return null;
  return (
    <details className="a11y__log">
      <summary>Speech history ({spoken.length})</summary>
      <ol>
        {spoken.map((s, i) => (
          <li key={i} className={i === 0 ? '' : 'faint'}>
            {s}
          </li>
        ))}
      </ol>
    </details>
  );
}
