// A run's Path: what each step did, with the page before and after, and the
// trace.
import type { RunInfo, RunPath } from '@pwt/shared';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CircleX,
  FileSearch,
  Globe,
  LayoutGrid,
  ListFilter,
  LoaderCircle,
  Maximize2,
  Pause,
  Play,
  Rows3,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { TraceViewerFrame } from '../../components/TraceViewerFrame.tsx';
import { Badge, Button, Callout, cx, EmptyState } from '../../components/ui.tsx';
import { api } from '../../lib/api.ts';
import { duration, testTone } from '../../lib/format.ts';
import { loadPref, savePref } from '../../lib/prefs.ts';
import { useRun } from '../../lib/queries.ts';
import { EntryShot, entryIcon, firstLine, hasMoment, sideLabel, urlChange, type Item, type Side } from './parts.tsx';
import { PathLightbox } from './PathLightbox.tsx';

const PLAY_INTERVAL_MS = 1400;
/** Step-through layout constants, mirrored in views.css (.viewer__shots, figcaption). */
const SHOTS_PAD = 16;
const SHOTS_GAP = 20;
const CAPTION_H = 36;

type Mode = 'board' | 'step' | 'trace';

type CardSize = 's' | 'm' | 'l';
const CARD_SIZE_KEY = 'pwt.path.cardSize';
/** Minimum card width per size, for portrait (phone) and landscape screens. */
const CARD_WIDTHS: Record<CardSize, { portrait: number; landscape: number }> = {
  s: { portrait: 150, landscape: 240 },
  m: { portrait: 210, landscape: 340 },
  l: { portrait: 320, landscape: 560 },
};

function savedCardSize(): CardSize {
  const v = loadPref(CARD_SIZE_KEY);
  if (v === 's' || v === 'm' || v === 'l') return v;
  return 'm';
}

/**
 * The visual path of a routine run on one device: every click, fill and
 * assertion as screenshots, with where it clicked and what it led to.
 */
export function RunPathView() {
  const { id = '', deviceId = '' } = useParams();
  const [search, setSearch] = useSearchParams();
  const navigate = useNavigate();
  const { data: run } = useRun(id);

  const device = run?.devices.find((d) => d.device.id === deviceId);
  const testIndex = Number(search.get('test') ?? 0);
  const test = device?.tests[testIndex];
  const view = search.get('view');
  /** An Android run: its path is drawn from the device's own pictures (the daemon builds it the same way). */
  const onAndroid = !!device?.device.android && !!test?.deviceSteps?.length;
  const mode: Mode = view === 'step' || view === 'trace' ? view : 'board';
  const [showAssertions, setShowAssertions] = useState(false);
  const [current, setCurrent] = useState(0);
  const [zoom, setZoom] = useState<{ index: number; side: Side } | null>(null);
  const [cardSize, setCardSize] = useState<CardSize>(savedCardSize);
  const changeCardSize = (size: CardSize) => {
    setCardSize(size);
    savePref(CARD_SIZE_KEY, size);
  };

  const { data: path, error, isLoading } = useQuery({
    queryKey: ['path', id, deviceId, test?.id],
    queryFn: () => api.runPath(id, deviceId, test!.id),
    enabled: !!test?.trace || onAndroid,
    staleTime: Infinity,
  });

  const items = useMemo<Item[]>(() => {
    if (!path) return [];
    let index = 0;
    return path.steps.flatMap((step) => step.entries.map((entry) => ({ entry, step, index: index++ })));
  }, [path]);

  const setMode = (view: Mode, at?: number) => {
    if (at !== undefined) setCurrent(at);
    const next = new URLSearchParams(search);
    next.set('view', view);
    setSearch(next, { replace: true });
  };

  // ?checkpoint=<name> (the Accessibility and Android tabs): opens on that screen, its last action (Android: its last step).
  const checkpoint = search.get('checkpoint');
  useEffect(() => {
    if (!checkpoint) return;
    const at = items.findLast((i) => i.step.title === checkpoint)?.index ?? -1;
    if (at < 0) return;
    setCurrent(at);
    const next = new URLSearchParams(search);
    next.delete('checkpoint');
    next.set('view', 'step');
    setSearch(next, { replace: true });
  }, [checkpoint, items, search, setSearch]);

  if (!run || !device) return null;
  const tone = testTone(device.status);

  return (
    <div className={cx('page page--wide path-page', mode === 'trace' && 'path-page--fill')}>
      {/* One compact row: back, title + status, device switch, view switch. */}
      <header className="path-head">
        <Link to={`/runs/${run.id}`} className="path-head__back" title={`Back to the ${run.routineName} run`}>
          <ArrowLeft size={16} />
        </Link>
        <h1 className="path-head__title">{run.routineName}</h1>
        <span className="run-meta">
          <Badge tone={tone.tone}>{tone.label}</Badge>
          {run.devices.length < 2 && <span>{device.device.name}</span>}
          <span className="mono">
            {device.device.viewport.width}×{device.device.viewport.height}
          </span>
          {path && <span>{duration(path.durationMs)}</span>}
          {items.length > 0 && <span>{items.filter((i) => i.entry.kind !== 'assertion').length} actions</span>}
          {onAndroid && <span>the device's own screen</span>}
        </span>
        <div className="grow" />
        <DeviceTabs
          run={run}
          deviceId={deviceId}
          onSelect={(d) => {
            const next = new URLSearchParams(search);
            next.delete('test');
            navigate(`/runs/${run.id}/path/${d}?${next}`);
          }}
        />
        <div className="segmented" role="tablist" aria-label="View">
          <button role="tab" aria-selected={mode === 'board'} onClick={() => setMode('board')}>
            <LayoutGrid size={14} /> Storyboard
          </button>
          <button role="tab" aria-selected={mode === 'step'} onClick={() => setMode('step')}>
            <Rows3 size={14} /> Step through
          </button>
          <button
            role="tab"
            aria-selected={mode === 'trace'}
            onClick={() => setMode('trace')}
            title="Playwright's trace viewer: exact DOM snapshots, network, console"
          >
            <FileSearch size={14} /> Trace viewer
          </button>
        </div>
      </header>

      {device.tests.length > 1 && (
        <div className="tabs" role="tablist" aria-label="Tests">
          {device.tests.map((t, i) => (
            <button
              key={t.id}
              role="tab"
              className="tab"
              aria-selected={i === testIndex}
              onClick={() => {
                const next = new URLSearchParams(search);
                next.set('test', String(i));
                setSearch(next, { replace: true });
              }}
            >
              {t.title}
            </button>
          ))}
        </div>
      )}

      {!test?.trace && !onAndroid ? (
        <EmptyState icon={LoaderCircle} title={device.status === 'running' ? 'Still running' : 'No trace for this device'}>
          The path is built from the Playwright trace once the test on this device has finished.
        </EmptyState>
      ) : mode === 'trace' && test?.trace ? (
        <TraceViewer runId={run.id} trace={test.trace} />
      ) : error ? (
        <Callout tone="err" icon={CircleX}>
          {(error as Error).message}
        </Callout>
      ) : isLoading || !path ? (
        <EmptyState icon={LoaderCircle} title="Reading the trace…">
          The first time, every action is rendered from its exact DOM snapshot. This takes a few seconds.
        </EmptyState>
      ) : mode === 'board' ? (
        <Storyboard
          path={path}
          items={items}
          showAssertions={showAssertions}
          onToggleAssertions={() => setShowAssertions(!showAssertions)}
          cardSize={cardSize}
          onCardSize={changeCardSize}
          onOpen={(i) => setMode('step', i)}
          onZoom={(index, side) => setZoom({ index, side })}
        />
      ) : (
        <StepThrough
          path={path}
          items={items}
          current={Math.min(current, items.length - 1)}
          onChange={setCurrent}
          onZoom={(side) => setZoom({ index: Math.min(current, items.length - 1), side })}
        />
      )}

      {zoom && path && items[zoom.index] && (
        <PathLightbox
          path={path}
          items={items}
          index={zoom.index}
          side={zoom.side}
          onNavigate={(index, side) => {
            setZoom({ index, side });
            setCurrent(index);
          }}
          onClose={() => setZoom(null)}
        />
      )}
    </div>
  );
}

function DeviceTabs({ run, deviceId, onSelect }: { run: RunInfo; deviceId: string; onSelect: (id: string) => void }) {
  if (run.devices.length < 2) return null;
  return (
    <div className="segmented" role="tablist" aria-label="Devices">
      {run.devices.map((d) => {
        const t = testTone(d.status);
        return (
          <button key={d.device.id} role="tab" aria-selected={d.device.id === deviceId} onClick={() => onSelect(d.device.id)}>
            <span className={`dot tone-${t.tone}`} />
            {d.device.name}
          </button>
        );
      })}
    </div>
  );
}

function TraceViewer({ runId, trace }: { runId: string; trace: string }) {
  return <TraceViewerFrame traceUrl={new URL(api.runFileUrl(runId, trace), location.origin).href} />;
}

// ── Storyboard: every action as a screenshot card, grouped by checkpoint ──

function Storyboard({
  path,
  items,
  showAssertions,
  onToggleAssertions,
  cardSize,
  onCardSize,
  onOpen,
  onZoom,
}: {
  path: RunPath;
  items: Item[];
  showAssertions: boolean;
  onToggleAssertions: () => void;
  cardSize: CardSize;
  onCardSize: (size: CardSize) => void;
  onOpen: (index: number) => void;
  onZoom: (index: number, side: Side) => void;
}) {
  const portrait = path.viewport.height > path.viewport.width;
  const minWidth = CARD_WIDTHS[cardSize][portrait ? 'portrait' : 'landscape'];
  return (
    <div className="stack" style={{ gap: 20 }}>
      <div className="row">
        <button className="chip-toggle" aria-pressed={showAssertions} onClick={onToggleAssertions}>
          <CircleCheck size={12} style={{ verticalAlign: -2 }} /> Show assertions
        </button>
        <div className="segmented segmented--small" role="tablist" aria-label="Card size">
          {(['s', 'm', 'l'] as const).map((size) => (
            <button key={size} role="tab" aria-selected={cardSize === size} onClick={() => onCardSize(size)}>
              {size.toUpperCase()}
            </button>
          ))}
        </div>
        <span className="faint" style={{ fontSize: 'var(--text-sm)' }}>
          Red dot = where it clicked, outline = the element it hit. Click an image to zoom, the caption to step through.
        </span>
      </div>
      {path.steps.map((step) => {
        const stepItems = items.filter(
          (i) => i.step === step && (showAssertions || i.entry.kind !== 'assertion' || i.entry.error),
        );
        return (
          <section key={step.id} className="board-step" style={{ marginLeft: step.depth * 20 }}>
            <header className={cx('board-step__head', step.status === 'failed' && 'board-step__head--failed')}>
              {step.status === 'failed' ? <CircleX size={16} /> : <CircleCheck size={16} />}
              <span className="grow">{step.title}</span>
              <span className="faint">{duration(step.durationMs)}</span>
            </header>
            {stepItems.length === 0 ? (
              <p className="faint board-step__empty">Only assertions in this step.</p>
            ) : (
              <div className="board-grid" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${minWidth}px, 1fr))` }}>
                {stepItems.map((item) => (
                  <BoardCard
                    key={item.entry.id}
                    item={item}
                    path={path}
                    onOpen={() => onOpen(item.index)}
                    onZoom={(side) => onZoom(item.index, side)}
                  />
                ))}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

function BoardCard({
  item,
  path,
  onOpen,
  onZoom,
}: {
  item: Item;
  path: RunPath;
  onOpen: () => void;
  onZoom: (side: Side) => void;
}) {
  const { entry } = item;
  const side: Side = hasMoment(entry) ? 'moment' : 'after';
  const Icon = entryIcon(entry);
  const opened = urlChange(entry);
  return (
    <div className={cx('board-card', entry.error && 'board-card--failed')}>
      <button className="board-card__shot" onClick={() => onZoom(side)} title="Zoom in">
        <EntryShot entry={entry} side={side} viewport={path.viewport} />
        <span className="board-card__zoom">
          <Maximize2 size={14} />
        </span>
      </button>
      <button
        className="board-card__caption"
        onClick={onOpen}
        title={[entry.title, entry.target, entry.detail && '= ' + entry.detail, '(step through from here)'].filter(Boolean).join(' ')}
      >
        <div className="row" style={{ gap: 6 }}>
          <span className="board-card__num">{item.index + 1}</span>
          <Icon size={13} className="board-card__icon" />
          <span className="board-card__title truncate">{entry.title}</span>
        </div>
        {entry.target && <div className="board-card__target truncate">{entry.target}</div>}
        {entry.detail && <div className="board-card__target truncate">= {entry.detail}</div>}
        {opened && (
          <div className="board-card__url truncate">
            <ArrowRight size={11} /> {opened}
          </div>
        )}
        {entry.error && <div className="board-card__error truncate">{firstLine(entry.error)}</div>}
      </button>
    </div>
  );
}

// ── Step through: timeline on the left, big before/after on the right ──

function StepThrough({
  path,
  items,
  current,
  onChange,
  onZoom,
}: {
  path: RunPath;
  items: Item[];
  current: number;
  onChange: (i: number) => void;
  onZoom: (side: Side) => void;
}) {
  const [playing, setPlaying] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const item = items[current];

  // Keyboard: ←/→ to move, space to play/pause.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, select, textarea')) return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        onChange(Math.min(current + 1, items.length - 1));
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        onChange(Math.max(current - 1, 0));
      } else if (e.key === ' ') {
        e.preventDefault();
        setPlaying((p) => !p);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current, items.length, onChange]);

  // Autoplay through the path like a slideshow.
  useEffect(() => {
    if (!playing) return;
    if (current >= items.length - 1) {
      setPlaying(false);
      return;
    }
    const timer = setTimeout(() => onChange(current + 1), PLAY_INTERVAL_MS);
    return () => clearTimeout(timer);
  }, [playing, current, items.length, onChange]);

  // Keep the current item visible by scrolling only the timeline (scrollIntoView
  // would scroll the whole page too).
  useEffect(() => {
    const list = listRef.current;
    const el = list?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!list || !el) return;
    if (el.offsetTop < list.scrollTop || el.offsetTop + el.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = el.offsetTop - list.clientHeight / 2;
    }
  }, [current]);

  // Landscape screens show one big image with a switch; portrait ones fit side by side.
  const [side, setSide] = useState<'moment' | 'after'>('moment');
  // A failure's full message opens over the images instead of pushing them down.
  const [showError, setShowError] = useState(false);
  useEffect(() => setShowError(false), [current]);

  // The view fills the visible height below its top; images are sized to fit the
  // space left for them (like the live device screen), so nothing scrolls away.
  const rootRef = useRef<HTMLDivElement>(null);
  const shotsRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number>();
  const [area, setArea] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const root = rootRef.current;
    const main = root?.closest('.shell__main');
    if (!root || !main) return;
    const fit = () => {
      const top = root.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop;
      setHeight(Math.max(440, main.clientHeight - top - 24));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(main);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const el = shotsRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setArea({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  if (!item) return <EmptyState icon={ListFilter} title="Nothing recorded" />;
  const { entry } = item;
  const portrait = path.viewport.height > path.viewport.width;
  const opened = urlChange(entry);
  const withMoment = hasMoment(entry);
  // The layout is fixed per device: phones always get two slots (moment | after),
  // wide screens one. The size depends only on the space available, never on the
  // entry, so images keep the same size and position while stepping through.
  const slots = portrait ? 2 : 1;
  const scale = Math.max(
    0.05,
    Math.min(
      (area.w - SHOTS_PAD * 2 - SHOTS_GAP * (slots - 1)) / slots / path.viewport.width,
      (area.h - SHOTS_PAD * 2 - CAPTION_H) / path.viewport.height,
    ),
  );
  const size = { width: Math.floor(path.viewport.width * scale), height: Math.floor(path.viewport.height * scale) };
  const zoomable = (shotSide: Side) => (
    <button className="viewer__zoomable" onClick={() => onZoom(shotSide)} title="Zoom in">
      <EntryShot entry={entry} side={shotSide} viewport={path.viewport} size={size} />
    </button>
  );
  const showing = withMoment ? side : 'after';
  const Icon = entryIcon(entry);
  const fullText = [entry.title, entry.target, entry.detail && `= ${entry.detail}`].filter(Boolean).join(' ');

  return (
    <div className="stepper-view" ref={rootRef} style={{ height }}>
      <aside className="timeline panel" ref={listRef}>
        {path.steps.map((step) => (
          <div key={step.id}>
            <div className={cx('timeline__step', step.status === 'failed' && 'timeline__step--failed')}>
              {step.status === 'failed' ? <CircleX size={13} /> : <CircleCheck size={13} />}
              <span className="truncate">{step.title}</span>
            </div>
            {items
              .filter((i) => i.step === step)
              .map((i) => {
                const Icon = entryIcon(i.entry);
                return (
                  <button
                    key={i.entry.id}
                    className={cx(
                      'timeline__item',
                      i.entry.kind === 'assertion' && 'timeline__item--assert',
                      i.entry.kind === 'other' && 'timeline__item--other',
                      i.entry.error && 'timeline__item--failed',
                    )}
                    aria-current={i.index === current}
                    onClick={() => onChange(i.index)}
                  >
                    <span className="timeline__num">{i.index + 1}</span>
                    <Icon size={13} />
                    <span className="truncate grow">
                      {i.entry.title}
                      {i.entry.target && <span className="faint"> {i.entry.target}</span>}
                    </span>
                  </button>
                );
              })}
          </div>
        ))}
      </aside>

      <section className="viewer panel">
        <header className="viewer__head">
          <Button variant="ghost" icon={ChevronLeft} onClick={() => onChange(Math.max(current - 1, 0))} disabled={current === 0} aria-label="Previous" />
          <Button
            variant="ghost"
            icon={playing ? Pause : Play}
            onClick={() => setPlaying(!playing)}
            aria-label={playing ? 'Pause' : 'Play'}
            title="Play through the path (space)"
          />
          <Button
            variant="ghost"
            icon={ChevronRight}
            onClick={() => onChange(Math.min(current + 1, items.length - 1))}
            disabled={current === items.length - 1}
            aria-label="Next"
          />
          <span className="faint mono" style={{ fontSize: 'var(--text-sm)' }}>
            {current + 1} / {items.length}
          </span>
          <div className="grow" />
          <span className="faint" style={{ fontSize: 'var(--text-sm)' }}>
            at {duration(entry.startMs)} · took {duration(entry.durationMs)}
          </span>
        </header>

        {/* Fixed height: every line stays one line, so the images below never move. */}
        <div className="viewer__info">
          <div className="viewer__line faint truncate">{item.step.title}</div>
          <div className="viewer__line viewer__title" title={fullText}>
            <Icon size={16} />
            <span className="viewer__action">{entry.title}</span>
            {entry.target && <code className="viewer__target">{entry.target}</code>}
          </div>
          <div className="viewer__line viewer__meta">
            {entry.detail && <code className="viewer__target">= {entry.detail}</code>}
            {opened && (
              <span className="board-card__url truncate">
                <Globe size={12} /> opened {opened}
              </span>
            )}
            {entry.error && (
              <>
                <span className="viewer__error truncate">{firstLine(entry.error)}</span>
                <Button size="sm" variant="ghost" onClick={() => setShowError(!showError)}>
                  {showError ? 'Hide error' : 'Show error'}
                </Button>
              </>
            )}
          </div>
        </div>

        <div className="viewer__shots" ref={shotsRef}>
          {showError && entry.error && <pre className="test-error viewer__error-pop">{entry.error}</pre>}
          {portrait ? (
            <>
              <figure style={{ width: size.width }}>
                <figcaption>{sideLabel(entry, 'moment')}</figcaption>
                {withMoment ? (
                  zoomable('moment')
                ) : (
                  <div className="shot shot--placeholder" style={size}>
                    {entry.kind === 'assertion' ? 'A check: nothing was clicked here' : 'No image of this moment'}
                  </div>
                )}
              </figure>
              <figure style={{ width: size.width }}>
                <figcaption>{sideLabel(entry, 'after')}</figcaption>
                {zoomable('after')}
              </figure>
            </>
          ) : (
            <figure style={{ width: size.width }}>
              <figcaption>
                {withMoment ? (
                  <div className="segmented segmented--small" role="tablist">
                    <button role="tab" aria-selected={showing === 'moment'} onClick={() => setSide('moment')}>
                      {sideLabel(entry, 'moment')}
                    </button>
                    <button role="tab" aria-selected={showing === 'after'} onClick={() => setSide('after')}>
                      {sideLabel(entry, 'after')}
                    </button>
                  </div>
                ) : (
                  sideLabel(entry, 'after')
                )}
              </figcaption>
              {zoomable(showing)}
            </figure>
          )}
        </div>
      </section>
    </div>
  );
}
