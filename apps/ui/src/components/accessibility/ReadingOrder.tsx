// The page as a screen reader reads it, in order.
import { type ReadingItem, type ReadingKind } from '@pwt/shared';
import { useQuery } from '@tanstack/react-query';
import { CircleAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api } from '../../lib/api.ts';
import { Button, Callout } from '../ui.tsx';

const KINDS: { kind: ReadingKind | 'all'; label: string }[] = [
  { kind: 'all', label: 'Everything' },
  { kind: 'heading', label: 'Headings' },
  { kind: 'landmark', label: 'Landmarks' },
  { kind: 'link', label: 'Links' },
  { kind: 'field', label: 'Form fields' },
  { kind: 'button', label: 'Buttons' },
  { kind: 'image', label: 'Images' },
];

export function ReadingOrder({ sessionId, url, onPick }: { sessionId: string; url?: string; onPick: (item: ReadingItem) => void }) {
  const [kind, setKind] = useState<ReadingKind | 'all'>('all');
  const reading = useQuery({ queryKey: ['a11yReading', sessionId, url], queryFn: () => api.a11yReading(sessionId), enabled: !!url, retry: false });
  const items = useMemo(() => (reading.data ?? []).filter((i) => kind === 'all' || i.kind === kind), [reading.data, kind]);
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of reading.data ?? []) m.set(i.kind, (m.get(i.kind) ?? 0) + 1);
    return m;
  }, [reading.data]);
  return (
    <div className="stack">
      <div className="row" style={{ flexWrap: 'wrap', gap: 4 }}>
        {KINDS.map((k) => (
          <button key={k.kind} className="chip-toggle" aria-pressed={kind === k.kind} onClick={() => setKind(k.kind)}>
            {k.label}
            {k.kind !== 'all' && <span className="faint"> {counts.get(k.kind) ?? 0}</span>}
          </button>
        ))}
        <Button size="sm" variant="ghost" loading={reading.isFetching} onClick={() => void reading.refetch()}>
          Read again
        </Button>
      </div>
      <p className="faint" style={{ margin: 0, fontSize: 'var(--text-sm)' }}>
        The page in the order a screen reader reads it. Headings and landmarks are what its users jump between; images without a name
        are read as just “graphic”.
      </p>
      {reading.error && (
        <Callout tone="err" icon={CircleAlert}>
          {(reading.error as Error).message}
        </Callout>
      )}
      <ol className="a11y-list a11y-list--reading">
        {items.map((item, i) => {
          const missing = !item.name && ['image', 'link', 'button', 'field'].includes(item.kind);
          return (
            <li key={i} style={{ paddingLeft: kind === 'all' ? Math.min(item.depth, 6) * 12 : 0 }}>
              <button className="a11y-row" disabled={!item.name} onClick={() => onPick(item)} title={item.name ? 'Show it on the page' : undefined}>
                <span className={`a11y-kind a11y-kind--${item.kind}`}>{kindLabel(item)}</span>
                <span className={`grow a11y-row__text${missing ? ' a11y-row__text--missing' : ''}`}>
                  {item.kind === 'text' ? item.name : item.announcement}
                  {item.url && <span className="a11y-row__meta"> → {item.url}</span>}
                  {missing && <span className="a11y-row__meta"> · no name</span>}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function kindLabel(item: ReadingItem): string {
  switch (item.kind) {
    case 'heading':
      return `H${item.level ?? ''}`;
    case 'landmark':
      return 'region';
    case 'field':
      return 'field';
    case 'image':
      return 'img';
    case 'text':
      return 'text';
    default:
      return item.role.slice(0, 7);
  }
}
