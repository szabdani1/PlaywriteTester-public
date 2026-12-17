// A routine's variants (docs/plans/variants.md): the default (as recorded, its
// own checks) and each variant made by hand, some of the routine's requests
// answered otherwise (what you write, or no answer at all), each with its own
// checks. A variant starts from what the request really sent and got.
import { changeLabel, NO_ANSWER_INFO, NO_ANSWERS, type FlowStep, type NoAnswer, type RecordedCalls, type StepRequest, type Variant, type VariantChange } from '@pwt/shared';
import { ChevronDown, ChevronRight, CircleCheck, Eye, Pencil, Plus, Trash2, TriangleAlert, X } from 'lucide-react';
import { useState } from 'react';
import { Modal } from '../../components/Modal.tsx';
import { Badge, Button, Callout, cx, Field } from '../../components/ui.tsx';
import { slugify } from '../../lib/format.ts';

/** The requests the steps make, in step order, each with the first step making it (its number). */
function requestsOf(steps: FlowStep[]): { key: string; step: number }[] {
  const out = new Map<string, number>();
  let n = 0;
  for (const s of steps) {
    if (s.action !== 'checkpoint') n++;
    for (const key of s.calls ?? []) if (!out.has(key)) out.set(key, n);
  }
  return [...out].map(([key, step]) => ({ key, step }));
}

export function VariantsSection({
  steps,
  calls,
  variants,
  onChange,
  onShow,
  busy,
  starting,
  onStarted,
}: {
  steps: FlowStep[];
  /** What each request sent and got, as recorded (the file's, and the ones seen now). */
  calls: RecordedCalls;
  variants: Variant[];
  onChange: (variants: Variant[]) => void;
  onShow: (variant: Variant) => void;
  busy: boolean;
  /** A request picked under a step: a new variant changing it. */
  starting?: string;
  onStarted: () => void;
}) {
  const [editing, setEditing] = useState<Variant | 'new'>();
  const [open, setOpen] = useState(true);
  const requests = requestsOf(steps);
  const ownChecks = steps.filter((s) => s.action === 'expect').length;
  const dialog = editing ?? (starting ? 'new' : undefined);
  const close = () => {
    setEditing(undefined);
    onStarted();
  };
  return (
    <section className="editor-variants">
      <header className="panel__head">
        <button type="button" className="editor-values__toggle grow" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <span className="panel__title">Variants</span> <span className="faint">{variants.length + 1}</span>
        </button>
        <Button variant="ghost" size="sm" icon={Plus} onClick={() => setEditing('new')} disabled={!requests.length} title={requests.length ? 'New variant: some requests answered otherwise, with its own checks' : 'Replay the routine first: its steps note the requests they make'} />
      </header>
      {open && (
        <div className="editor-values__body">
          <div className="editor-variants__row">
            <CircleCheck size={13} className="tone-text-ok" />
            <span className="editor-variants__name">Default</span>
            <span className="faint truncate grow">as recorded: the real backend</span>
            <Badge tone={ownChecks ? 'ok' : 'warn'} title="The routine's own checks">
              {ownChecks ? `${ownChecks} check${ownChecks === 1 ? '' : 's'}` : 'no checks'}
            </Badge>
          </div>
          {variants.map((v) => (
            <div key={v.id} className="editor-variants__row">
              <span className="editor-variants__name truncate" title={v.name}>
                {v.name}
              </span>
              <span className="faint truncate grow" title={v.changes.map(changeText).join('\n')}>
                {v.changes.map(changeText).join('; ')}
              </span>
              <Badge tone={v.expect.length ? 'ok' : 'warn'} title={v.expect.length ? 'What the page must show then' : 'No checks yet: the run shows what the page did, nothing is checked'}>
                {v.expect.length ? `${v.expect.length} check${v.expect.length === 1 ? '' : 's'}` : 'no checks'}
              </Badge>
              <Button size="sm" variant="ghost" icon={Eye} onClick={() => onShow(v)} disabled={busy} title="Show me: the browser replays to the step making the request, with the changes; then click what the page should show to check it" aria-label={`Show me ${v.name}`} />
              <Button size="sm" variant="ghost" icon={Pencil} onClick={() => setEditing(v)} title="Change this variant" aria-label={`Change ${v.name}`} />
              <Button size="sm" variant="ghost" icon={Trash2} onClick={() => onChange(variants.filter((x) => x.id !== v.id))} title="Remove this variant" aria-label={`Remove ${v.name}`} />
            </div>
          ))}
          {!requests.length ? (
            <p className="faint editor-values__help">Replay the routine (▶ Replay): its steps note the requests they make. Then make variants of their answers: the server unreachable, a timeout, an error the backend gives…</p>
          ) : (
            variants.length === 0 && (
              <p className="faint editor-values__help">
                + makes one: pick a request (or click one under a step), answer it otherwise or not at all, then Show me and check what the page shows. The routine is done when all its variants have run.
              </p>
            )
          )}
        </div>
      )}
      {dialog && (
        <VariantDialog
          variant={dialog === 'new' ? undefined : dialog}
          start={dialog === 'new' ? starting : undefined}
          requests={requests}
          calls={calls}
          taken={variants.filter((v) => dialog === 'new' || v.id !== dialog.id).map((v) => v.id)}
          onClose={close}
          onSave={(variant) => {
            onChange(dialog === 'new' ? [...variants, variant] : variants.map((v) => (v.id === variant.id ? variant : v)));
            close();
          }}
        />
      )}
    </section>
  );
}

const changeText = (c: VariantChange) => `${c.request} → ${changeLabel(c)}`;

/** A change while it's edited: the answer as text fields. */
interface Draft {
  request: string;
  kind: 'answer' | NoAnswer;
  ms: string;
  status: string;
  headers: string;
  body: string;
}

function draftOf(change: VariantChange | undefined, request: string, recorded: StepRequest | undefined): Draft {
  const written = change && typeof change.respond !== 'string' ? change.respond : undefined;
  const headers = written ? { ...(written.contentType ? { 'content-type': written.contentType } : {}), ...written.headers } : (recorded?.headers ?? {});
  return {
    request,
    kind: change ? (typeof change.respond === 'string' ? change.respond : 'answer') : 'answer',
    ms: change?.ms ? String(change.ms) : '',
    status: String(written?.status ?? recorded?.status ?? 200),
    headers: Object.entries(headers)
      .map(([k, v]) => `${k}: ${v}`)
      .join('\n'),
    body: written ? (written.body === undefined ? '' : typeof written.body === 'string' ? written.body : JSON.stringify(written.body, null, 2)) : pretty(recorded?.body),
  };
}

function changeOf(d: Draft): VariantChange {
  if (d.kind !== 'answer') return { request: d.request, respond: d.kind, ...(d.ms && NO_ANSWER_INFO[d.kind].ms !== undefined ? { ms: Number(d.ms) } : {}) };
  const headers: Record<string, string> = {};
  let contentType: string | undefined;
  for (const line of d.headers.split('\n')) {
    const at = line.indexOf(':');
    if (at <= 0) continue;
    const name = line.slice(0, at).trim().toLowerCase();
    const value = line.slice(at + 1).trim();
    if (name === 'content-type') contentType = value;
    else if (name) headers[name] = value;
  }
  let body: unknown = d.body;
  try {
    body = d.body.trim() ? JSON.parse(d.body) : undefined;
  } catch {
    /* not JSON: sent as text */
  }
  return {
    request: d.request,
    respond: { status: Number(d.status), ...(body !== undefined ? { body } : {}), ...(contentType ? { contentType } : {}), ...(Object.keys(headers).length ? { headers } : {}) },
  };
}

function pretty(text: string | undefined): string {
  if (!text) return '';
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

const statusOk = (s: string) => /^\d{3}$/.test(s) && Number(s) >= 100 && Number(s) <= 599;

function VariantDialog({
  variant,
  start,
  requests,
  calls,
  taken,
  onClose,
  onSave,
}: {
  variant?: Variant;
  start?: string;
  requests: { key: string; step: number }[];
  calls: RecordedCalls;
  taken: string[];
  onClose: () => void;
  onSave: (variant: Variant) => void;
}) {
  const [name, setName] = useState(variant?.name ?? '');
  const first = start ?? requests[0]?.key ?? '';
  const [drafts, setDrafts] = useState<Draft[]>(() => (variant ? variant.changes.map((c) => draftOf(c, c.request, calls[c.request])) : [draftOf(undefined, first, calls[first])]));
  const set = (i: number, d: Partial<Draft>) => setDrafts(drafts.map((x, j) => (j === i ? { ...x, ...d } : x)));
  const unused = requests.find((r) => !drafts.some((d) => d.request === r.key));
  const valid = name.trim() && drafts.length > 0 && drafts.every((d) => d.request && (d.kind !== 'answer' || statusOk(d.status)));
  const save = () => {
    const finalName = name.trim();
    const id = variant?.id ?? freeId(slugify(finalName) || 'variant', taken);
    onSave({ id, name: finalName, changes: drafts.map(changeOf), expect: variant?.expect ?? [] });
  };
  return (
    <Modal
      title={variant ? `Variant · ${variant.name}` : 'New variant'}
      wide
      onClose={onClose}
      foot={
        <Button variant="primary" onClick={save} disabled={!valid}>
          {variant ? 'Save' : 'Add'}
        </Button>
      }
    >
      <Field label="Name (what the results call it)">
        <input className="input" value={name} autoFocus placeholder="e.g. Server unreachable" onChange={(e) => setName(e.target.value)} />
      </Field>
      {drafts.map((d, i) => {
        const recorded = calls[d.request];
        return (
          <div key={i} className="variant-change">
            <div className="row">
              <Field label={drafts.length > 1 ? `Request ${i + 1}` : 'The request'}>
                <select className="select mono" value={d.request} onChange={(e) => set(i, draftOf(undefined, e.target.value, calls[e.target.value]))} aria-label="The request">
                  {requests.map((r) => (
                    <option key={r.key} value={r.key} disabled={r.key !== d.request && drafts.some((x) => x.request === r.key)}>
                      {r.key} (step {r.step})
                    </option>
                  ))}
                  {!requests.some((r) => r.key === d.request) && <option value={d.request}>{d.request} (no step makes it now)</option>}
                </select>
              </Field>
              {drafts.length > 1 && <Button variant="ghost" size="sm" icon={X} onClick={() => setDrafts(drafts.filter((_, j) => j !== i))} title="Leave this request as it is" aria-label="Remove this request" />}
            </div>
            <RecordedCall call={recorded} />
            <div className="segmented" role="radiogroup" aria-label="How it answers">
              <button type="button" role="radio" className="segmented__item" aria-checked={d.kind === 'answer'} onClick={() => set(i, { kind: 'answer' })}>
                Answer it with…
              </button>
              <button type="button" role="radio" className="segmented__item" aria-checked={d.kind !== 'answer'} onClick={() => set(i, { kind: d.kind === 'answer' ? 'unreachable' : d.kind })}>
                No answer
              </button>
            </div>
            {d.kind === 'answer' ? (
              <div className="variant-answer">
                <Field label="Status">
                  <input className={cx('input mono', !statusOk(d.status) && 'input--invalid')} inputMode="numeric" value={d.status} onChange={(e) => set(i, { status: e.target.value.replace(/[^0-9]/g, '').slice(0, 3) })} aria-label="Status" />
                </Field>
                <Field label="Headers (name: value, one a line)">
                  <textarea className="input mono variant-body" rows={2} value={d.headers} onChange={(e) => set(i, { headers: e.target.value })} spellCheck={false} aria-label="Headers" />
                </Field>
                <Field label="Body (JSON or text; empty: no body)">
                  <textarea className="input mono variant-body" rows={8} value={d.body} onChange={(e) => set(i, { body: e.target.value })} spellCheck={false} aria-label="Body" />
                </Field>
                {recorded && <p className="faint project-help">It starts as the recorded answer: change it to what the backend answers in this case (an error, an empty list…).</p>}
              </div>
            ) : (
              <div className="variant-answer">
                <Field label="What happens">
                  <select className="select" value={d.kind} onChange={(e) => set(i, { kind: e.target.value as NoAnswer, ms: '' })} aria-label="What happens">
                    {NO_ANSWERS.map((k) => (
                      <option key={k} value={k}>
                        {NO_ANSWER_INFO[k].label}: {NO_ANSWER_INFO[k].hint}
                      </option>
                    ))}
                  </select>
                </Field>
                {NO_ANSWER_INFO[d.kind].ms !== undefined && (
                  <Field label={d.kind === 'slow' ? 'Late by (ms)' : 'Fails after (ms)'}>
                    <input className="input mono" inputMode="numeric" value={d.ms} placeholder={String(NO_ANSWER_INFO[d.kind].ms)} onChange={(e) => set(i, { ms: e.target.value.replace(/[^0-9]/g, '') })} />
                  </Field>
                )}
                {d.kind === 'lost' && (
                  <Callout tone="warn" icon={TriangleAlert}>
                    The backend really gets the request and does its work (a message is sent); only its answer never arrives.
                  </Callout>
                )}
              </div>
            )}
          </div>
        );
      })}
      {unused && (
        <Button size="sm" icon={Plus} onClick={() => setDrafts([...drafts, draftOf(undefined, unused.key, calls[unused.key])])}>
          Another request
        </Button>
      )}
      {!variant && <p className="faint project-help">Then Show me: the browser replays to the step making the request with this in place; click what the page should show to check it.</p>}
    </Modal>
  );
}

/** What a request sent and got when it was recorded. */
function RecordedCall({ call }: { call?: StepRequest }) {
  if (!call) return <p className="faint project-help">Not seen yet with its data: replay the routine to see what it sends and gets.</p>;
  const bad = call.failed || (call.status ?? 0) >= 400;
  return (
    <details className="recorded-call" open>
      <summary>
        Recorded: <span className={cx('step-request__status', bad && 'step-request__status--bad')}>{call.failed ? 'failed' : call.status}</span>
        {call.url && <span className="mono faint truncate"> {call.url}</span>}
      </summary>
      <div className="recorded-call__parts">
        <div>
          <div className="field__label">Sent</div>
          <pre className="recorded-call__body">{pretty(call.requestBody) || '(nothing)'}</pre>
        </div>
        <div>
          <div className="field__label">Got{call.contentType ? ` · ${call.contentType}` : ''}</div>
          <pre className="recorded-call__body">{pretty(call.body) || '(empty)'}</pre>
        </div>
      </div>
    </details>
  );
}

function freeId(base: string, taken: string[]): string {
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}
