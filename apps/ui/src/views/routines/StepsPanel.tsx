// A flow's steps while recording or editing: each step, its state when replayed, editing it;
// its variables (the accounts' username, password and 2FA code, and its own
// name = text ones), picked for what a step types; the requests each
// step makes, and the routine's variants (VariantsSection: each with what the
// page must show then, recorded with "Show me").
import { ACCOUNT_FIELDS, accountToken, type AccountConfig, type AccountField, type FlowStep, type RecordedCalls, type RecorderState, type RoutineInput, type StepRequest, type StepRunState, type Variant } from '@pwt/shared';
import { checkLocatorCode } from '@pwt/shared/locator';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowLeft, ArrowUp, Braces, Check, ChevronDown, ChevronRight, CircleCheck, Eye, Waypoints, TriangleAlert, CircleSlash, CircleX, CornerDownLeft, Flag, Globe, Keyboard, KeyRound, ListFilter, LoaderCircle, Lock, LockOpen, MousePointer2, MousePointerClick, Move, Plus, RotateCw, SquareCheck, Trash2, Unlink, Upload, UserRound, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Badge, Button, Callout, cx, EmptyState } from '../../components/ui.tsx';
import { api } from '../../lib/api.ts';
import { useAction, useSecrets } from '../../lib/queries.ts';
import { VariantsSection } from './VariantsSection.tsx';

export function StepsPanel({
  sessionId,
  recorder,
  accounts,
  inputs,
  onInputs,
  variants,
  onVariants,
  calls,
}: {
  sessionId: string;
  recorder: RecorderState;
  accounts: AccountConfig[];
  inputs: RoutineInput[];
  onInputs: (inputs: RoutineInput[]) => void;
  variants: Variant[];
  onVariants: (variants: Variant[]) => void;
  /** What each request sent and got, as recorded. */
  calls: RecordedCalls;
}) {
  // Showing a variant: its steps (the checks of what the page shows then) are the ones listed and edited.
  const showing = recorder.variant;
  const steps = showing ? showing.steps : recorder.steps;
  const update = useAction(api.setRecordedSteps);
  const updateVariant = useAction(api.setVariantSteps);
  const show = useAction(api.showVariant);
  const done = useAction(api.endVariant);
  /** A request clicked under a step: a new variant changing it. */
  const [starting, setStarting] = useState<string>();
  const listRef = useRef<HTMLOListElement>(null);
  const count = steps.filter((s) => s.action !== 'checkpoint').length;

  // Follow new steps as they are recorded.
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [steps.length]);

  const setSteps = (next: FlowStep[]) => (showing ? updateVariant.mutate([sessionId, next]) : update.mutate([sessionId, next]));
  const replace = (i: number, step: FlowStep) => setSteps(steps.map((s, j) => (j === i ? step : s)));
  const move = (i: number, by: number) => {
    const j = i + by;
    if (j < 0 || j >= steps.length) return;
    const next = [...steps];
    [next[i], next[j]] = [next[j]!, next[i]!];
    setSteps(next);
  };
  /** What a step typed becomes a value of the routine (named after its field): its text is then set in one place. */
  const makeValue = (i: number) => {
    const step = steps[i];
    if (step?.action !== 'fill') return;
    const name = freeName(fieldName(step.target), inputs);
    onInputs([...inputs, { name, value: step.value ?? '' }]);
    const { value: _value, ...rest } = step;
    replace(i, { ...rest, input: name });
  };
  const renameValue = (from: string, to: string) => setSteps(steps.map((s) => ('input' in s && s.input === from ? ({ ...s, input: to } as FlowStep) : s)));

  return (
    <aside className="editor__steps panel">
      {!showing && <VariablesSection accounts={accounts} inputs={inputs} onChange={onInputs} onRename={renameValue} />}
      {showing ? (
        <div className="editor-variant-shown">
          <div className="row">
            <Eye size={14} />
            <span className="grow">
              Variant: <strong>{showing.name}</strong>
            </span>
            <Button size="sm" variant="primary" icon={Check} loading={done.isPending} onClick={() => done.mutate([sessionId])}>
              Done
            </Button>
          </div>
          {showing.error ? (
            <Callout tone="err" icon={TriangleAlert}>
              {showing.error}
            </Callout>
          ) : (
            <p className="faint">
              {showing.ready
                ? 'The page now shows what the app does then. Click "Check element", then what it should show (a message, a toast, the URL) to check it; add as many checks as it needs.'
                : 'Replaying to the step making the request, with the variant’s changes…'}
            </p>
          )}
        </div>
      ) : null}
      <header className="panel__head">
        <div className="panel__title grow">
          {showing ? 'Checks of this variant' : 'Steps'} <span className="faint">{count}</span>
        </div>
        {!showing && recorder.replay?.error && <Badge tone="err">Replay failed</Badge>}
        {!showing && recorder.replay && !recorder.replay.running && !recorder.replay.error && <Badge tone="ok">Replay passed</Badge>}
      </header>
      {!showing && recorder.replay?.error && <div className="editor__replay-error">{recorder.replay.error}</div>}
      {steps.length === 0 ? (
        <EmptyState icon={MousePointerClick} title={showing ? 'No checks yet' : 'Nothing recorded yet'}>
          {showing ? 'Click "Check element" above the browser, then what the page shows.' : 'Click and type in the browser. Every action becomes a step.'}
        </EmptyState>
      ) : (
        <ol className="flow-steps" ref={listRef}>
          {steps.map((step, i) => (
            <StepRow
              key={i}
              number={steps.slice(0, i + 1).filter((s) => s.action !== 'checkpoint').length}
              step={step}
              state={recorder.replay?.states[i]}
              inputs={inputs}
              accounts={accounts}
              {...(showing ? {} : { requests: recorder.requests?.[i], onRequest: setStarting })}
              onMakeValue={() => makeValue(i)}
              onChange={(s) => replace(i, s)}
              onDelete={() => setSteps(steps.filter((_, j) => j !== i))}
              onMove={(by) => move(i, by)}
            />
          ))}
        </ol>
      )}
      {!showing && (
        <VariantsSection
          steps={recorder.steps}
          calls={calls}
          variants={variants}
          onChange={onVariants}
          busy={show.isPending || !!recorder.replay?.running}
          onShow={(variant) => show.mutate([sessionId, variant, inputs])}
          starting={starting}
          onStarted={() => setStarting(undefined)}
        />
      )}
    </aside>
  );
}

const ACTION_LABEL: Record<FlowStep['action'], { icon: LucideIcon; label: string }> = {
  checkpoint: { icon: Flag, label: 'Checkpoint' },
  goto: { icon: Globe, label: 'Go to' },
  click: { icon: MousePointerClick, label: 'Click' },
  hover: { icon: MousePointer2, label: 'Hover' },
  drag: { icon: Move, label: 'Drag' },
  upload: { icon: Upload, label: 'Upload' },
  fill: { icon: Keyboard, label: 'Type' },
  press: { icon: CornerDownLeft, label: 'Press' },
  select: { icon: ListFilter, label: 'Choose' },
  check: { icon: SquareCheck, label: 'Tick' },
  expect: { icon: CircleCheck, label: 'Check' },
  goBack: { icon: ArrowLeft, label: 'Go back' },
  reload: { icon: RotateCw, label: 'Reload' },
  swipe: { icon: Move, label: 'Swipe' },
};

const EXPECT_LABEL = { visible: 'is visible', hidden: 'is hidden', text: 'has text', value: 'has value', url: 'URL is', count: 'count is' };

function StepRow({
  number,
  step,
  state,
  inputs,
  accounts,
  requests,
  onRequest,
  onMakeValue,
  onChange,
  onDelete,
  onMove,
}: {
  /** Display number: counts real steps only, not checkpoints. */
  number: number;
  step: FlowStep;
  state?: StepRunState;
  inputs: RoutineInput[];
  accounts: AccountConfig[];
  /** The API requests the step made (seen while recording and in replays). */
  requests?: StepRequest[];
  /** One of its requests picked: a new variant changing it. */
  onRequest?: (key: string) => void;
  onMakeValue: () => void;
  onChange: (step: FlowStep) => void;
  onDelete: () => void;
  onMove: (by: number) => void;
}) {
  const { icon: Icon, label } = ACTION_LABEL[step.action];

  if (step.action === 'checkpoint') {
    return (
      <li className="flow-step flow-step--checkpoint">
        <Flag size={13} />
        <EditableText value={step.name} onCommit={(name) => onChange({ ...step, name: name || step.name })} className="grow" />
        <RowActions onDelete={onDelete} onMove={onMove} />
      </li>
    );
  }

  const title =
    step.action === 'click' && (step.button || step.double)
      ? clickTitle(step)
      : step.action === 'check'
      ? step.checked
        ? 'Tick'
        : 'Untick'
      : step.action === 'press'
        ? `Press ${step.key}`
        : step.action === 'expect'
          ? `Check: ${EXPECT_LABEL[step.assert]}`
          : label;

  return (
    <li className={cx('flow-step', state && `flow-step--${state}`, step.optional && 'flow-step--optional')}>
      <span className="flow-step__num">{number}</span>
      <span className="flow-step__state">{stateIcon(state) ?? <Icon size={14} />}</span>
      <div className="flow-step__body">
        <div className="flow-step__title">
          {title}
          {step.optional && <Badge>optional</Badge>}
        </div>
        {'target' in step && step.target !== undefined && (
          <EditableText
            mono
            value={step.target}
            validate={checkLocatorCode}
            onCommit={(target) => target && onChange({ ...step, target } as FlowStep)}
          />
        )}
        {step.action === 'goto' && <EditableText mono value={step.url} onCommit={(url) => url && onChange({ ...step, url })} />}
        {step.action === 'select' && <EditableText value={step.value} prefix="= " onCommit={(value) => onChange({ ...step, value })} />}
        {step.action === 'fill' && <FillValue step={step} inputs={inputs} accounts={accounts} onMakeValue={onMakeValue} onChange={onChange} />}
        {step.action === 'drag' && (
          <EditableText mono value={step.to} prefix="→ " validate={checkLocatorCode} onCommit={(to) => to && onChange({ ...step, to })} />
        )}
        {step.action === 'upload' && (
          <EditableText
            mono
            value={step.files.join(', ')}
            prefix="files: "
            onCommit={(files) => onChange({ ...step, files: files.split(',').map((f) => f.trim()).filter(Boolean) })}
          />
        )}
        {onRequest && (step.calls?.length || requests?.length) ? <StepRequests step={step} requests={requests ?? []} onRequest={onRequest} /> : null}
        {step.action === 'expect' && step.input !== undefined && (
          <div className="flow-step__fill">
            <ValueChip name={step.input} inputs={inputs} />
            <Button variant="ghost" size="sm" icon={Unlink} title="Check a fixed text instead of the value" onClick={() => onChange({ ...withoutInput(step), value: valueOf(step.input!, inputs) })} />
          </div>
        )}
        {step.action === 'expect' && step.input === undefined && step.value !== undefined && (
          <div className="flow-step__fill">
            <EditableText
              value={String(step.value)}
              prefix="= "
              onCommit={(value) => onChange({ ...step, value: step.assert === 'count' ? Number(value) : value })}
              className="grow"
            />
            {(step.assert === 'text' || step.assert === 'value') && inputs.length > 0 && (
              <select
                className="select select--sm flow-step__use-value"
                value=""
                onChange={(e) => {
                  if (!e.target.value) return;
                  const { value: _value, ...rest } = step;
                  onChange({ ...rest, input: e.target.value });
                }}
                title="Check one of the routine's values instead (e.g. the subject it typed earlier)"
                aria-label="Check a value instead"
              >
                <option value="">{'{ } value…'}</option>
                {inputs.map((i) => (
                  <option key={i.name} value={i.name}>
                    {i.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}
      </div>
      <RowActions
        onDelete={onDelete}
        onMove={onMove}
        optional={step.optional}
        onToggleOptional={() => onChange({ ...step, optional: !step.optional || undefined } as FlowStep)}
      />
    </li>
  );
}

function clickTitle(step: Extract<FlowStep, { action: 'click' }>): string {
  if (step.button === 'right') return step.double ? 'Double right-click' : 'Right-click';
  if (step.button === 'middle') return step.double ? 'Double middle-click' : 'Middle-click';
  return 'Double-click';
}

type FillStep = Extract<FlowStep, { action: 'fill' }>;

/**
 * A typed value, or a secret's name: secrets keep the value out of the flow
 * file (it lives in workspace/secrets.local.yaml) and out of traces.
 */
function FillValue({ step, inputs, accounts, onMakeValue, onChange }: { step: FillStep; inputs: RoutineInput[]; accounts: AccountConfig[]; onMakeValue: () => void; onChange: (step: FlowStep) => void }) {
  const qc = useQueryClient();
  const { data: secrets } = useSecrets();
  const [setting, setSetting] = useState(false);
  const toSecret = useAction(async () => {
    const hint = /getByLabel\('([^']+)'/.exec(step.target)?.[1] ?? /name: '([^']+)'/.exec(step.target)?.[1] ?? 'secret';
    const { name } = await api.createSecret(hint, step.value ?? '');
    await qc.invalidateQueries({ queryKey: ['secrets'] });
    onChange({ ...step, value: undefined, secret: name });
  });
  const save = useAction(
    async (value: string) => {
      await api.setSecret(step.secret!, value);
      await qc.invalidateQueries({ queryKey: ['secrets'] });
      setSetting(false);
    },
    { success: 'Secret saved' },
  );

  // Typing a variable: an account's, or one of the routine's own.
  const pick = (choice: string) => {
    if (!choice) return;
    const { value: _v, input: _i, secret: _s, ...rest } = step;
    onChange(choice.startsWith('input:') ? { ...rest, input: choice.slice(6) } : { ...rest, value: choice });
  };
  const picker = <VariablePicker accounts={accounts} inputs={inputs} onPick={pick} />;
  const variable = step.value !== undefined ? accountVariableOf(step.value, accounts) : undefined;
  if (variable) {
    return (
      <div className="flow-step__fill">
        <AccountChip {...variable} />
        {picker}
        <Button variant="ghost" size="sm" icon={Unlink} title="Type a fixed text here instead" onClick={() => onChange({ ...step, value: '' })} />
      </div>
    );
  }
  if (step.input !== undefined) {
    return (
      <div className="flow-step__fill">
        <ValueChip name={step.input} inputs={inputs} />
        {picker}
        <Button variant="ghost" size="sm" icon={Unlink} title="Type a fixed text here instead of the variable" onClick={() => onChange({ ...withoutInput(step), value: valueOf(step.input!, inputs) })} />
      </div>
    );
  }
  if (!step.secret) {
    return (
      <div className="flow-step__fill">
        <EditableText value={step.value ?? ''} prefix="= " onCommit={(value) => onChange({ ...step, value })} className="grow" />
        {picker}
        <Button variant="ghost" size="sm" icon={Braces} onClick={onMakeValue} title="Make it a variable: named, set in the routine's variables ({run} makes it new each run), and checkable later" />
        <Button
          variant="ghost"
          size="sm"
          icon={LockOpen}
          onClick={() => toSecret.mutate([])}
          loading={toSecret.isPending}
          title="Make this a secret: the value moves, encrypted, to workspace/secrets.local.yaml and is hidden in traces and logs"
        />
      </div>
    );
  }
  const known = secrets?.find((s) => s.name === step.secret);
  const missing = secrets && (!known || known.unreadable);
  return (
    <div className="flow-step__fill">
      <span
        className={cx('secret-chip', missing && 'secret-chip--missing')}
        title={
          known?.unreadable
            ? 'Its value was saved by another user or on another computer and can’t be read here: set it again'
            : missing
              ? 'This secret has no value yet'
              : 'Value kept encrypted in workspace/secrets.local.yaml'
        }
      >
        <Lock size={11} /> {step.secret}
      </span>
      {setting ? (
        <input
          autoFocus
          type="password"
          className="input input--sm grow"
          placeholder="New value, Enter to save"
          onBlur={() => setSetting(false)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') save.mutate([e.currentTarget.value]);
            if (e.key === 'Escape') setSetting(false);
          }}
        />
      ) : (
        <button className="flow-step__text" onClick={() => setSetting(true)} title={missing ? 'Set the value' : 'Change the value'}>
          {missing ? 'Set value…' : '••••••'}
        </button>
      )}
    </div>
  );
}

// ── requests ─────────────────────────────────────────────────────────────

/** The API requests a step makes (as noted, and as seen now); clicking one makes a variant of its answer. */
function StepRequests({ step, requests, onRequest }: { step: FlowStep; requests: StepRequest[]; onRequest: (key: string) => void }) {
  const keys = [...new Set([...(step.calls ?? []), ...requests.map((r) => r.key)])];
  return (
    <div className="step-requests">
      {keys.map((key) => {
        const seen = requests.find((r) => r.key === key);
        return (
          <button key={key} type="button" className="step-request" onClick={() => onRequest(key)} title="New variant: this request answered otherwise (an error, no answer…), with its own checks">
            <Waypoints size={11} />
            <span className="mono truncate">{key}</span>
            {seen && <span className={cx('step-request__status', (seen.failed || (seen.status ?? 0) >= 400) && 'step-request__status--bad')}>{seen.failed ? 'failed' : seen.status}</span>}
            {seen && seen.count > 1 && <span className="faint">×{seen.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

// ── variables ────────────────────────────────────────────────────────────

const FIELD_LABEL: Record<AccountField, string> = { username: 'username', password: 'password', code: '2FA code' };

/** An account's variable in a typed text ({anna.password}), if that's all it is. */
function accountVariableOf(value: string, accounts: AccountConfig[]): { account: string; field: AccountField } | undefined {
  for (const a of accounts) for (const f of ACCOUNT_FIELDS) if (value === accountToken(a.id, f)) return { account: a.name, field: f };
  return undefined;
}

function AccountChip({ account, field }: { account: string; field: AccountField }) {
  const Icon = field === 'username' ? UserRound : field === 'code' ? KeyRound : Lock;
  return (
    <span className="secret-chip account-chip" title={field === 'code' ? 'A fresh code is made when the step types it, as the account’s authenticator app would' : field === 'password' ? 'Kept encrypted on the Project page' : 'From the Project page'}>
      <Icon size={11} /> {account} · {FIELD_LABEL[field]}
    </span>
  );
}

/** Which variable a step types: an account's username, password or 2FA code, or one of the routine's own. */
function VariablePicker({ accounts, inputs, onPick }: { accounts: AccountConfig[]; inputs: RoutineInput[]; onPick: (choice: string) => void }) {
  if (!accounts.length && !inputs.length) return null;
  return (
    <select className="select select--sm flow-step__use-value" value="" onChange={(e) => onPick(e.target.value)} title="Type a variable here" aria-label="Type a variable">
      <option value="">{'{ } variable…'}</option>
      {accounts.map((a) => (
        <optgroup key={a.id} label={a.name}>
          {ACCOUNT_FIELDS.map((f) => (
            <option key={f} value={accountToken(a.id, f)}>
              {a.name} · {FIELD_LABEL[f]}
            </option>
          ))}
        </optgroup>
      ))}
      {inputs.length > 0 && (
        <optgroup label="This routine">
          {inputs.map((i) => (
            <option key={i.name} value={`input:${i.name}`}>
              {i.name}
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
}

/** The variables: the accounts' (from the Project page), then the routine's own name = text ones ({run}, {date}, {time} filled in when it runs). */
function VariablesSection({ accounts, inputs, onChange, onRename }: { accounts: AccountConfig[]; inputs: RoutineInput[]; onChange: (inputs: RoutineInput[]) => void; onRename: (from: string, to: string) => void }) {
  const [open, setOpen] = useState(true);
  useEffect(() => {
    if (inputs.length) setOpen(true);
  }, [inputs.length]);
  const set = (i: number, input: RoutineInput) => onChange(inputs.map((x, j) => (j === i ? input : x)));
  return (
    <section className="editor-values">
      <header className="panel__head">
        <button type="button" className="editor-values__toggle grow" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <span className="panel__title">Variables</span> <span className="faint">{inputs.length + accounts.length * ACCOUNT_FIELDS.length}</span>
        </button>
        <Button
          variant="ghost"
          size="sm"
          icon={Plus}
          onClick={() => {
            setOpen(true);
            onChange([...inputs, { name: freeName('Value', inputs), value: '' }]);
          }}
          title="Add a variable of this routine (name = text)"
        />
      </header>
      {open && (
        <div className="editor-values__body">
          {accounts.map((a) => (
            <div key={a.id} className="editor-values__row account-variables" title="Pick one for a typed step ({ } variable…); typing it while recording picks it">
              {ACCOUNT_FIELDS.map((f) => (
                <AccountChip key={f} account={a.name} field={f} />
              ))}
            </div>
          ))}
          {!accounts.length && <p className="faint editor-values__help">Accounts added on the Project page show here: their username, password and 2FA code, to type in the login.</p>}
          {inputs.length === 0 && <p className="faint editor-values__help">Your own: + adds name = text; a typed step's text becomes one with {'{ }'}.</p>}
          {inputs.map((input, i) => (
            <div key={i} className="editor-values__row">
              <EditableText
                value={input.name}
                validate={(name) => (!name.trim() ? 'Give it a name' : inputs.some((x, j) => j !== i && x.name === name.trim()) ? 'Another variable has this name' : null)}
                onCommit={(name) => {
                  set(i, { ...input, name: name.trim() });
                  onRename(input.name, name.trim());
                }}
                className="editor-values__name"
              />
              <EditableText value={input.value} prefix="= " onCommit={(value) => set(i, { ...input, value })} className="grow" />
              <Button variant="ghost" size="sm" icon={Trash2} onClick={() => onChange(inputs.filter((_, j) => j !== i))} title="Remove this variable (steps that use it then fail: give them text first)" />
            </div>
          ))}
          {inputs.length > 0 && (
            <p className="faint editor-values__help">
              In a variable: <code>{'{run}'}</code> a code new each run (the same for every routine of a test run), <code>{'{date}'}</code>, <code>{'{time}'}</code>, and an account's, e.g. <code>{'{anna.username}'}</code>.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

function ValueChip({ name, inputs }: { name: string; inputs: RoutineInput[] }) {
  const value = inputs.find((i) => i.name === name)?.value;
  return (
    <span className={cx('secret-chip value-chip', value === undefined && 'secret-chip--missing')} title={value === undefined ? 'The routine has no variable with this name' : `The variable "${name}": ${value}`}>
      <Braces size={11} /> {name}
      {value !== undefined && <span className="faint truncate">= {value}</span>}
    </span>
  );
}

/** A name for a typed field's value: its label ("Subject"), or the hint. */
function fieldName(target: string): string {
  return /getByLabel\('([^']+)'/.exec(target)?.[1] ?? /getByPlaceholder\('([^']+)'/.exec(target)?.[1] ?? /name: '([^']+)'/.exec(target)?.[1] ?? 'Value';
}

function freeName(base: string, inputs: RoutineInput[]): string {
  let name = base;
  for (let n = 2; inputs.some((i) => i.name === name); n++) name = `${base} ${n}`;
  return name;
}

function valueOf(name: string, inputs: RoutineInput[]): string {
  return inputs.find((i) => i.name === name)?.value ?? '';
}

function withoutInput<S extends FlowStep>(step: S): S {
  const { input: _input, ...rest } = step as S & { input?: string };
  return rest as S;
}

function RowActions({
  onDelete,
  onMove,
  optional,
  onToggleOptional,
}: {
  onDelete: () => void;
  onMove: (by: number) => void;
  optional?: boolean;
  onToggleOptional?: () => void;
}) {
  return (
    <div className="flow-step__actions">
      {onToggleOptional && (
        <Button
          variant="ghost"
          size="sm"
          icon={CircleSlash}
          onClick={onToggleOptional}
          title={optional ? 'Make required' : 'Make optional: skip instead of failing if the element is missing'}
          className={optional ? 'is-on' : undefined}
        />
      )}
      <Button variant="ghost" size="sm" icon={ArrowUp} onClick={() => onMove(-1)} title="Move up" />
      <Button variant="ghost" size="sm" icon={ArrowDown} onClick={() => onMove(1)} title="Move down" />
      <Button variant="ghost" size="sm" icon={Trash2} onClick={onDelete} title="Delete step" />
    </div>
  );
}

/** Click to edit; Enter or blur commits, Esc cancels. */
function EditableText({
  value,
  onCommit,
  validate,
  mono,
  prefix,
  className,
}: {
  value: string;
  onCommit: (value: string) => void;
  validate?: (value: string) => string | null;
  mono?: boolean;
  prefix?: string;
  className?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const error = draft !== null && validate ? validate(draft) : null;
  const commit = () => {
    if (draft !== null && !error && draft !== value) onCommit(draft);
    setDraft(null);
  };
  if (draft !== null) {
    return (
      <input
        autoFocus
        className={cx('input input--sm flow-step__input', mono && 'mono', error && 'input--invalid', className)}
        value={draft}
        title={error ?? undefined}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') setDraft(null);
        }}
      />
    );
  }
  return (
    <button className={cx('flow-step__text', mono && 'mono', className)} onClick={() => setDraft(value)} title="Click to edit">
      {prefix}
      {value || <span className="faint">(empty)</span>}
    </button>
  );
}

function stateIcon(state?: StepRunState) {
  switch (state) {
    case 'running':
      return <LoaderCircle size={14} className="spin" />;
    case 'passed':
      return <CircleCheck size={14} />;
    case 'failed':
      return <CircleX size={14} />;
    case 'skipped':
      return <CircleSlash size={14} />;
    default:
      return null;
  }
}
