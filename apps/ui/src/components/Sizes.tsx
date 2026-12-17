// Picking the sizes a routine or a test plan runs on, and adding one of your own
// (kept in devices.yaml for every routine and test plan).
import type { ResolvedDevice } from '@pwt/shared';
import { Monitor, Plus, Smartphone, Tablet } from 'lucide-react';
import { useState } from 'react';
import { api } from '../lib/api.ts';
import { useAction } from '../lib/queries.ts';
import { Modal } from './Modal.tsx';
import { Button, Field } from './ui.tsx';

export const categoryIcon = { desktop: Monitor, tablet: Tablet, phone: Smartphone };

/** Phones and tablets are simulated: a browser at their size, pixel density and touch. */
function sizeTitle(d: ResolvedDevice): string {
  return d.category === 'desktop' ? `${d.name}: a desktop browser window` : `${d.name}: simulated, a browser at this ${d.category}'s size, pixel density and touch`;
}

function DevicePicker({ devices, value, onChange, label }: { devices: ResolvedDevice[]; value: string[]; onChange: (ids: string[]) => void; label: string }) {
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  return (
    <Field label={`${label} (${value.length})`}>
      <div className="device-picker">
        {devices.map((d) => {
          const Icon = categoryIcon[d.category];
          return (
            <button key={d.id} type="button" className="device-option" aria-pressed={value.includes(d.id)} onClick={() => toggle(d.id)} title={sizeTitle(d)}>
              <Icon size={15} className="device-option__icon" />
              <span className="device-option__name truncate">{d.name}</span>
              <span className="device-option__meta faint">
                {d.category !== 'desktop' && <span>simulated</span>}
                <span className="mono">
                  {d.viewport.width}×{d.viewport.height}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </Field>
  );
}

export function SizePicker({ devices, value, onChange }: { devices: ResolvedDevice[]; value: string[]; onChange: (ids: string[]) => void }) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="stack size-picker">
      <DevicePicker devices={devices} value={value} onChange={onChange} label="Sizes" />
      <div>
        <Button size="sm" variant="ghost" icon={Plus} onClick={() => setAdding(true)}>
          Add a size
        </Button>
      </div>
      {adding && <SizeDialog onClose={() => setAdding(false)} onAdded={(id) => onChange([...value, id])} />}
    </div>
  );
}

function SizeDialog({ onClose, onAdded }: { onClose: () => void; onAdded: (id: string) => void }) {
  const [name, setName] = useState('');
  const [width, setWidth] = useState('1280');
  const [height, setHeight] = useState('800');
  const [type, setType] = useState<'desktop' | 'tablet' | 'phone'>('desktop');
  const add = useAction(api.addSize, { success: 'Size added' });
  const valid = [width, height].every((v) => /^\d+$/.test(v) && Number(v) >= 200 && Number(v) <= 4000);
  const submit = () =>
    add.mutate([{ name: name.trim() || `${width} × ${height}`, width: Number(width), height: Number(height), type }], {
      onSuccess: (device) => {
        onAdded(device.id);
        onClose();
      },
    });
  return (
    <Modal
      title="Add a size"
      onClose={onClose}
      foot={
        <Button variant="primary" onClick={submit} loading={add.isPending} disabled={!valid}>
          Add
        </Button>
      }
    >
      <form className="stack" onSubmit={(e) => (e.preventDefault(), valid && submit())}>
        <Field label="Name">
          <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Laptop 1280" />
        </Field>
        <div className="row">
          <Field label="Width (px)">
            <input className="input mono" inputMode="numeric" value={width} onChange={(e) => setWidth(e.target.value)} />
          </Field>
          <Field label="Height (px)">
            <input className="input mono" inputMode="numeric" value={height} onChange={(e) => setHeight(e.target.value)} />
          </Field>
        </div>
        <Field label="Kind">
          <select className="select" value={type} onChange={(e) => setType(e.target.value as typeof type)}>
            <option value="desktop">Desktop: a browser window, the mouse</option>
            <option value="tablet">Tablet: a mobile browser, touch</option>
            <option value="phone">Phone: a mobile browser, touch</option>
          </select>
        </Field>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
