// What the recorder asks while recording (a secret, a checkpoint name…).
import { ACCOUNT_FIELDS, accountToken, type AccountConfig, type AccountField, type RecorderPrompt, type RoutineInput } from '@pwt/shared';
import { Ban, Braces, CircleCheck, Keyboard, KeyRound, ListFilter, Lock, Upload, UserRound, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../lib/api.ts';
import { useAction } from '../lib/queries.ts';
import { Button, cx } from './ui.tsx';

// What the recorder asks while recording in a live screen (routine editor,
// synced live view): pick a dropdown option, add a check, choose files, type a
// variable into the field just clicked.

const FIELD: Record<AccountField, { label: string; icon: typeof Lock }> = {
  username: { label: 'username', icon: UserRound },
  password: { label: 'password', icon: Lock },
  code: { label: '2FA code', icon: KeyRound },
};

export function PromptPopover({
  sessionId,
  prompt,
  scale,
  accounts = [],
  inputs = [],
}: {
  sessionId: string;
  prompt: RecorderPrompt;
  scale: number;
  /** What a text field can be typed with: the accounts' variables, the routine's own. */
  accounts?: AccountConfig[];
  inputs?: RoutineInput[];
}) {
  const answer = useAction(api.answerRecorder);
  const [text, setText] = useState(prompt.kind === 'assert' ? prompt.text : '');
  const cancel = () => answer.mutate([sessionId, { kind: 'cancel' }]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && cancel();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const style = { left: Math.max(8, prompt.x * scale - 140), top: prompt.y * scale + 6 };
  const frame = (body: ReactNode) => (
    <div className="prompt panel" style={style} onPointerDown={(e) => e.stopPropagation()}>
      <div className="prompt__head">
        <code className="truncate" title={prompt.target}>
          {prompt.target}
        </code>
        <Button variant="ghost" size="sm" icon={X} onClick={cancel} aria-label="Cancel" />
      </div>
      {body}
    </div>
  );
  if (prompt.kind === 'type') {
    if (!accounts.length && !inputs.length) return null;
    return (
      <div className="prompt prompt--type panel" style={style} onPointerDown={(e) => e.stopPropagation()} role="menu" aria-label="Type a variable">
        <div className="prompt__head">
          <span className="faint">Type a variable here, or just type</span>
          <Button variant="ghost" size="sm" icon={X} onClick={cancel} aria-label="Cancel" />
        </div>
        <div className="prompt__list">
          {accounts.map((a) => (
            <div key={a.id} className="prompt__group">
              <div className="prompt__group-name">{a.name}</div>
              {ACCOUNT_FIELDS.map((f) => {
                const { label, icon: Icon } = FIELD[f];
                return (
                  <button key={f} role="menuitem" className="prompt__item" disabled={answer.isPending} onClick={() => answer.mutate([sessionId, { kind: 'type', value: accountToken(a.id, f) }])}>
                    <Icon size={14} /> {a.name} · {label}
                  </button>
                );
              })}
            </div>
          ))}
          {inputs.length > 0 && (
            <div className="prompt__group">
              <div className="prompt__group-name">This routine</div>
              {inputs.map((i) => (
                <button key={i.name} role="menuitem" className="prompt__item" disabled={answer.isPending} onClick={() => answer.mutate([sessionId, { kind: 'type', value: i.value, input: i.name }])}>
                  <Braces size={14} /> {i.name}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }
  if (prompt.kind === 'upload') {
    return frame(
      <UploadPicker
        multiple={prompt.multiple}
        accept={prompt.accept}
        busy={answer.isPending}
        onFiles={(files) => answer.mutate([sessionId, { kind: 'upload', files }])}
      />,
    );
  }

  return frame(
    <>
      {prompt.kind === 'select' ? (
        <div className="prompt__list">
          {prompt.options.map((o) => (
            <button key={o.value} className={cx('prompt__item', o.selected && 'prompt__item--current')} onClick={() => answer.mutate([sessionId, { kind: 'select', value: o.value }])}>
              {o.label}
            </button>
          ))}
        </div>
      ) : (
        <div className="prompt__list">
          <button className="prompt__item" onClick={() => answer.mutate([sessionId, { kind: 'assert', assert: 'visible' }])}>
            <CircleCheck size={14} /> Is visible
          </button>
          <form
            className="prompt__item prompt__item--form"
            onSubmit={(e) => {
              e.preventDefault();
              answer.mutate([sessionId, { kind: 'assert', assert: 'text', value: text }]);
            }}
          >
            <span>Has text</span>
            <input className="input input--sm" value={text} onChange={(e) => setText(e.target.value)} />
            <Button size="sm" type="submit">
              Add
            </Button>
          </form>
          {prompt.value !== undefined && (
            <button className="prompt__item" onClick={() => answer.mutate([sessionId, { kind: 'assert', assert: 'value', value: prompt.value }])}>
              <Keyboard size={14} /> Has value “{prompt.value}”
            </button>
          )}
          <button className="prompt__item" onClick={() => answer.mutate([sessionId, { kind: 'assert', assert: 'count', value: prompt.count }])}>
            <ListFilter size={14} /> Count is {prompt.count}
          </button>
          <button className="prompt__item" onClick={() => answer.mutate([sessionId, { kind: 'assert', assert: 'hidden' }])}>
            <Ban size={14} /> Is hidden
          </button>
        </div>
      )}
    </>,
  );
}

/** The page opened a file chooser: pick files here; they're stored in workspace/flows/files. */
function UploadPicker({
  multiple,
  accept,
  busy,
  onFiles,
}: {
  multiple: boolean;
  accept?: string;
  busy: boolean;
  onFiles: (files: { name: string; base64: string }[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string>();
  const send = async (list: FileList | null) => {
    if (!list || list.length === 0) return;
    const files = Array.from(list).slice(0, multiple ? undefined : 1);
    if (files.some((f) => f.size > 40 * 1024 * 1024)) {
      setError('Files over 40 MB are not supported.');
      return;
    }
    onFiles(await Promise.all(files.map(async (f) => ({ name: f.name, base64: await toBase64(f) }))));
  };
  return (
    <div
      className={cx('upload-drop', over && 'upload-drop--over')}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        void send(e.dataTransfer.files);
      }}
    >
      <Upload size={18} />
      <div>
        The page asks for {multiple ? 'files' : 'a file'}
        {accept ? <span className="faint"> ({accept})</span> : null}.
      </div>
      <Button size="sm" variant="primary" loading={busy} onClick={() => input.current?.click()}>
        Choose {multiple ? 'files' : 'a file'}…
      </Button>
      <div className="faint">or drop here. Saved in workspace/flows/files so the routine can reuse it.</div>
      {error && <div className="upload-drop__error">{error}</div>}
      <input ref={input} type="file" hidden multiple={multiple} accept={accept} onChange={(e) => void send(e.target.files)} />
    </div>
  );
}

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

