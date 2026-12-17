// Running routines the tester's way: on some sizes, with click/tap, the
// keyboard or both (a routine remembers its own), and as each of its variants
// of their key requests; one run after another, its results as a grid.
import { routineSizes, testerPasses, type RoutineInfo, type RunInput, type WorkspaceSnapshot } from '@pwt/shared';
import { Play, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../lib/api.ts';
import { useAction, useEnvState } from '../lib/queries.ts';
import { Modal } from './Modal.tsx';
import { SizePicker } from './Sizes.tsx';
import { Button, Callout, Field } from './ui.tsx';

const INPUT_CHOICES: [RunInput, string, string][] = [
  ['click', 'Click / tap', 'Clicks with the mouse; taps on touch screens'],
  ['keyboard', 'Keyboard', 'No mouse: Tab to each element, Enter or Space'],
  ['both', 'Both', 'Click and tap, then once more with the keyboard'],
];

/** The input as one choice of three. */
export function InputChoice({ value, onChange }: { value: RunInput; onChange: (input: RunInput) => void }) {
  return (
    <div className="segmented" role="radiogroup" aria-label="Input">
      {INPUT_CHOICES.map(([input, label, title]) => (
        <button key={input} type="button" role="radio" aria-checked={value === input} className="segmented__item" title={title} onClick={() => onChange(input)}>
          {label}
        </button>
      ))}
    </div>
  );
}

/** How many runs: the default and each variant × each input on each of its sizes; and in words. */
export function runCount(ws: WorkspaceSnapshot, routines: RoutineInfo[], sizes: string[], input: RunInput): { runs: number; text: string } {
  const passes = testerPasses(
    input,
    sizes,
    (id) => !!ws.devices.find((d) => d.id === id)?.hasTouch,
    (id) => !!ws.devices.find((d) => d.id === id)?.android,
  );
  const ways = routines.reduce((n, r) => n + 1 + (r.variants ?? 0), 0);
  const variants = ways - routines.length;
  const runs = ways * passes.reduce((n, p) => n + p.devices.length, 0);
  const sizesText = `${sizes.length} size${sizes.length === 1 ? '' : 's'}`;
  const waysText = variants ? `the default and ${variants} variant${variants === 1 ? '' : 's'}` : 'as recorded';
  const inputs = [...new Set(passes.map((p) => (p.input === 'mouse' ? 'click' : p.input === 'touch' ? 'tap' : 'keyboard')))].join(', ');
  return { runs, text: `${runs} run${runs === 1 ? '' : 's'}: ${waysText}, ${inputs ? `by ${inputs}` : ''}, on ${sizesText}, one after another` };
}

export function TesterRunDialog({ routine, ws, onClose }: { routine: RoutineInfo; ws: WorkspaceSnapshot; onClose: () => void }) {
  const navigate = useNavigate();
  const { data: env } = useEnvState();
  const [sizes, setSizes] = useState(() => routineSizes(routine.sizes, ws.devices));
  const [input, setInput] = useState<RunInput>(routine.input ?? 'click');
  const create = useAction(async (check: Parameters<typeof api.createCheckRun>[0]) => {
    // A recorded routine keeps the sizes and input it was last run with.
    if (routine.flowId && (JSON.stringify(sizes) !== JSON.stringify(routine.sizes ?? []) || input !== (routine.input ?? 'click'))) {
      const flow = await api.flow(routine.flowId);
      await api.saveFlow({ ...flow, sizes, input });
    }
    return api.createCheckRun(check);
  });
  const siteInUse = env?.status === 'running';
  const count = runCount(ws, [routine], sizes, input);
  const start = () =>
    create.mutate([{ check: { name: routine.name, routines: [routine.id], devices: sizes, by: input, variants: true } }], {
      onSuccess: (run) => navigate(`/results/${run.id}`),
    });
  return (
    <Modal
      title={`Run · ${routine.name}`}
      onClose={onClose}
      foot={
        <Button variant="primary" icon={Play} onClick={start} loading={create.isPending} disabled={!siteInUse || sizes.length === 0}>
          Run
        </Button>
      }
    >
      {!siteInUse && (
        <Callout tone="warn" icon={TriangleAlert}>
          Pick a site first (top left); the routine runs on it. <Link to="/project">Project page</Link>
        </Callout>
      )}
      <SizePicker devices={ws.devices} value={sizes} onChange={setSizes} />
      <Field label="Input">
        <InputChoice value={input} onChange={setInput} />
      </Field>
      <p className="faint project-help">{count.text}.</p>
    </Modal>
  );
}
