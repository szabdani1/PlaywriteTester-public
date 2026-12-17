// The top bar: the app and its site, updates, the connection, the theme.
import { useQueryClient } from '@tanstack/react-query';
import { Moon, Sun } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { api } from '../lib/api.ts';
import { useConnection } from '../lib/events.tsx';
import { envTone } from '../lib/format.ts';
import { savePref } from '../lib/prefs.ts';
import { useAction, useEnvState, useWorkspace } from '../lib/queries.ts';
import { UpdatePill } from './AppStatus.tsx';
import { Modal } from './Modal.tsx';
import { Button, Field, StatusDot } from './ui.tsx';

export function TopBar() {
  const connection = useConnection();
  return (
    <header className="topbar">
      <AppPicker />
      <SitePicker />
      <div className="grow" />
      <UpdatePill />
      <div className="conn" title="Connection to the PlaywriteTester daemon">
        <StatusDot
          tone={connection === 'open' ? 'ok' : connection === 'connecting' ? 'info' : 'err'}
          pulse={connection === 'connecting'}
        />
        <span className="conn__label">
          {connection === 'open' ? 'Daemon' : connection === 'connecting' ? 'Connecting…' : 'Daemon offline'}
        </span>
      </div>
      <ThemeToggle />
    </header>
  );
}

/** The site routines run on: picking one starts using it (a site's URL is checked; an environment of this PC starts). */
function SitePicker() {
  const { data: ws } = useWorkspace();
  const { data: env } = useEnvState();
  const activate = useAction(api.activate);
  const sites = ws?.environments ?? [];
  const tone = envTone(env?.status ?? 'idle');
  const current = env?.envId && env.status !== 'idle' ? env.envId : '';
  if (!sites.length) {
    return (
      <Link to="/project" className="env-chip" title="Add a site on the Project page">
        <StatusDot tone="neutral" />
        <span className="env-chip__meta">No site yet: add one on the Project page</span>
      </Link>
    );
  }
  return (
    <label className="site-picker" title={env?.error ?? 'The site routines run on'}>
      <StatusDot tone={current ? tone.tone : 'neutral'} pulse={!!current && tone.pulse} />
      <select className="select" value={current} onChange={(e) => e.target.value && activate.mutate([e.target.value])} aria-label="Site" disabled={activate.isPending}>
        {!current && <option value="">Pick a site…</option>}
        {sites.map((e) => (
          <option key={e.id} value={e.id}>
            {e.name}
          </option>
        ))}
      </select>
      {current && env?.status !== 'running' && <span className="site-picker__state">{tone.label}</span>}
    </label>
  );
}

const NEW_APP = '+new';

/** The app the pages show (each has its own sites, accounts, routines and test plans); New app… makes one. */
function AppPicker() {
  const { data: ws } = useWorkspace();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  // Another app's things: a page of one of them (a routine, a result) goes back to its list.
  const after = async () => {
    await qc.invalidateQueries();
    navigate(`/${pathname.split('/')[1] === 'results' ? 'routines' : (pathname.split('/')[1] ?? 'project')}`);
  };
  const use = useAction(api.useApp);
  const create = useAction(api.createApp, { success: 'App added' });
  if (!ws) return null;
  return (
    <>
      <select
        className="select app-picker"
        value={ws.app.id}
        aria-label="App"
        title="The app the pages show: its sites, accounts, routines and test plans"
        disabled={use.isPending}
        onChange={(e) => (e.target.value === NEW_APP ? setNaming(true) : use.mutate([e.target.value], { onSuccess: after }))}
      >
        {ws.apps.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
        <option value={NEW_APP}>New app…</option>
      </select>
      {naming && (
        <Modal
          title="New app"
          onClose={() => setNaming(false)}
          foot={
            <Button variant="primary" disabled={!name.trim()} loading={create.isPending} onClick={() => create.mutate([name], { onSuccess: () => (setNaming(false), setName(''), void after()) })}>
              Add
            </Button>
          }
        >
          <Field label="Name">
            <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="CRM" />
          </Field>
          <p className="faint project-help">An app has its own sites (Dev, Release…), accounts, routines and test plans; only the sizes are shared.</p>
        </Modal>
      )}
    </>
  );
}

function ThemeToggle() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const explicit = document.documentElement.dataset.theme;
    if (explicit === 'light' || explicit === 'dark') return explicit;
    return matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  });

  const toggle = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    savePref('pwt.theme', next);
    setTheme(next);
  };

  return (
    <Button
      variant="ghost"
      icon={theme === 'dark' ? Sun : Moon}
      onClick={toggle}
      title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
      aria-label="Toggle theme"
    />
  );
}
