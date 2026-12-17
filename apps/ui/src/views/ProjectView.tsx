// The Project page: the sites routines run on, and the accounts they sign in
// with (their variables, and their 2FA codes as an authenticator app shows
// them).
import { accountToken, type AccountInfo, type ConfigIssue, type EnvironmentConfig, type WorkspaceSnapshot } from '@pwt/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Globe, KeyRound, Pencil, Play, Plus, Trash2, TriangleAlert, UserRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ConfirmDialog, Modal } from '../components/Modal.tsx';
import { Badge, Button, Callout, EmptyState, Field, PageHeader, Panel, StatusDot } from '../components/ui.tsx';
import { api } from '../lib/api.ts';
import { envTone, slugify } from '../lib/format.ts';
import { useAccounts, useAction, useEnvState, useWorkspace } from '../lib/queries.ts';

export function ProjectView() {
  const { data: ws } = useWorkspace();
  if (!ws) return null;
  return (
    <div className="page">
      <PageHeader
        title="Project"
        subtitle="The sites routines run on, and the accounts they sign in with."
      />
      {ws.issues.length > 0 && <Issues issues={ws.issues} />}
      <SitesPanel ws={ws} />
      <AccountsPanel ws={ws} />
    </div>
  );
}

function Issues({ issues }: { issues: ConfigIssue[] }) {
  return (
    <Callout tone="warn" icon={TriangleAlert}>
      <details>
        <summary>
          {issues.length} problem{issues.length === 1 ? '' : 's'} in the workspace's files
        </summary>
        <ul className="project-issues">
          {issues.map((i, n) => (
            <li key={n}>
              <code>{i.file}</code>: {i.message}
            </li>
          ))}
        </ul>
      </details>
    </Callout>
  );
}

// ── sites ─────────────────────────────────────────────────────────────────

function SitesPanel({ ws }: { ws: WorkspaceSnapshot }) {
  const { data: env } = useEnvState();
  const [editing, setEditing] = useState<EnvironmentConfig | 'new'>();
  const [removing, setRemoving] = useState<EnvironmentConfig>();
  const activate = useAction(api.activate);
  const remove = useAction(api.deleteSite, { success: 'Site removed' });
  return (
    <Panel
      title="Sites"
      padded={false}
      actions={
        <Button size="sm" icon={Plus} onClick={() => setEditing('new')}>
          Add a site
        </Button>
      }
    >
      {ws.environments.length === 0 ? (
        <EmptyState icon={Globe} title="No site yet" action={<Button icon={Plus} variant="primary" onClick={() => setEditing('new')}>Add a site</Button>}>
          A site is where the app under test runs: its address, e.g. https://staging.example.com.
        </EmptyState>
      ) : (
        <table className="table">
          <tbody>
            {ws.environments.map((site) => {
              const local = Object.keys(site.projects).length > 0;
              const inUse = env?.envId === site.id && env.status !== 'idle';
              const tone = envTone(inUse ? env!.status : 'idle');
              return (
                <tr key={site.id}>
                  <td className="project-cell-name">
                    <StatusDot tone={inUse ? tone.tone : 'neutral'} pulse={inUse && tone.pulse} /> {site.name}
                  </td>
                  <td className="mono truncate project-cell-url">
                    <a href={site.entryUrl} target="_blank" rel="noreferrer">
                      {site.entryUrl}
                    </a>
                  </td>
                  <td>{local ? <Badge title="Its projects start on this PC (environments/<id>.yaml)">Starts on this PC</Badge> : inUse ? <Badge tone={tone.tone}>{env!.status === 'running' ? 'In use' : tone.label}</Badge> : null}</td>
                  <td className="project-cell-actions">
                    {!inUse && (
                      <Button size="sm" icon={Play} onClick={() => activate.mutate([site.id])} loading={activate.isPending && activate.variables?.[0] === site.id}>
                        Use
                      </Button>
                    )}
                    {!local && (
                      <>
                        <Button size="sm" variant="ghost" icon={Pencil} onClick={() => setEditing(site)} title="Change its name or address" />
                        <Button size="sm" variant="ghost" icon={Trash2} onClick={() => setRemoving(site)} title="Remove this site" disabled={inUse} />
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {env?.status === 'failed' && env.error && (
        <div className="panel__body">
          <Callout tone="err" icon={TriangleAlert}>
            {env.error}
          </Callout>
        </div>
      )}
      {editing && <SiteDialog ws={ws} site={editing === 'new' ? undefined : editing} onClose={() => setEditing(undefined)} />}
      {removing && (
        <ConfirmDialog title={`Remove ${removing.name}?`} confirm="Remove" danger icon={Trash2} busy={remove.isPending} onConfirm={() => remove.mutate([removing.id], { onSuccess: () => setRemoving(undefined) })} onClose={() => setRemoving(undefined)}>
          Its file goes (<code>environments/{removing.id}.yaml</code>); routines and their results stay.
        </ConfirmDialog>
      )}
    </Panel>
  );
}

function SiteDialog({ ws, site, onClose }: { ws: WorkspaceSnapshot; site?: EnvironmentConfig; onClose: () => void }) {
  const [name, setName] = useState(site?.name ?? '');
  const [url, setUrl] = useState(site?.entryUrl ?? 'https://');
  const save = useAction(api.saveSite, { success: site ? 'Site saved' : 'Site added' });
  const submit = () => save.mutate([site?.id ?? freeId(slugify(name) || 'site', ws.environments.map((e) => e.id)), { name, url }], { onSuccess: onClose });
  return (
    <Modal
      title={site ? `Site · ${site.name}` : 'Add a site'}
      onClose={onClose}
      foot={
        <Button variant="primary" onClick={submit} loading={save.isPending} disabled={!name.trim() || !url.trim()}>
          {site ? 'Save' : 'Add'}
        </Button>
      }
    >
      <form className="stack" onSubmit={(e) => (e.preventDefault(), submit())}>
        <Field label="Name">
          <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Staging" />
        </Field>
        <Field label="Address">
          <input className="input mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://staging.example.com" />
        </Field>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

// ── accounts ──────────────────────────────────────────────────────────────

function AccountsPanel({ ws }: { ws: WorkspaceSnapshot }) {
  const { data: accounts } = useAccounts();
  const [editing, setEditing] = useState<AccountInfo | 'new'>();
  const [removing, setRemoving] = useState<AccountInfo>();
  const qc = useQueryClient();
  const remove = useAction(api.deleteAccount, { success: 'Account removed' });
  return (
    <Panel
      title="Accounts"
      padded={false}
      actions={
        <Button size="sm" icon={Plus} onClick={() => setEditing('new')}>
          Add an account
        </Button>
      }
    >
      {!accounts?.length ? (
        <EmptyState icon={UserRound} title="No account yet" action={<Button icon={Plus} variant="primary" onClick={() => setEditing('new')}>Add an account</Button>}>
          The users routines sign in as: a username, a password and, if it has two-step sign-in, its 2FA key. Passwords and keys are kept encrypted.
        </EmptyState>
      ) : (
        <table className="table">
          <tbody>
            {accounts.map((a) => (
              <tr key={a.id}>
                <td className="project-cell-name">
                  <UserRound size={14} /> {a.name}
                </td>
                <td className="truncate">
                  {a.username}
                  {a.siteValues && (
                    <div className="account-sites">
                      {Object.entries(a.siteValues).map(([site, own]) => (
                        <Badge key={site} title={[own.username && `username ${own.username}`, own.password && 'its own password', own.twoFactor && 'its own 2FA key'].filter(Boolean).join(', ')}>
                          {ws.environments.find((e) => e.id === site)?.name ?? site}: own values
                        </Badge>
                      ))}
                    </div>
                  )}
                  <div className="account-variables" title="What a routine's steps can type of this account">
                    {(['username', 'password', 'code'] as const).map((f) => (
                      <code key={f}>{accountToken(a.id, f)}</code>
                    ))}
                  </div>
                </td>
                <td>
                  {a.password === 'set' ? (
                    <Badge tone="ok">Password</Badge>
                  ) : (
                    <Badge tone="warn" title={a.password === 'unreadable' ? 'Saved by another Windows user or on another PC: enter it again' : undefined}>
                      {a.password === 'unreadable' ? 'Enter the password again' : 'No password'}
                    </Badge>
                  )}
                </td>
                <td>
                  <TwoFactor account={a} />
                </td>
                <td className="project-cell-actions">
                  <Button size="sm" variant="ghost" icon={Pencil} onClick={() => setEditing(a)} title="Change it" />
                  <Button size="sm" variant="ghost" icon={Trash2} onClick={() => setRemoving(a)} title="Remove this account" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {editing && (
        <AccountDialog
          ws={ws}
          taken={(accounts ?? []).map((a) => a.id)}
          account={editing === 'new' ? undefined : editing}
          onClose={() => {
            setEditing(undefined);
            void qc.invalidateQueries({ queryKey: ['accounts'] });
          }}
        />
      )}
      {removing && (
        <ConfirmDialog title={`Remove ${removing.name}?`} confirm="Remove" danger icon={Trash2} busy={remove.isPending} onConfirm={() => remove.mutate([removing.id], { onSuccess: () => setRemoving(undefined) })} onClose={() => setRemoving(undefined)}>
          Its password and 2FA key are deleted too. Routines that sign in as {removing.name} won't run until they get another account.
        </ConfirmDialog>
      )}
    </Panel>
  );
}

/** The account's 2FA: its current code (as its authenticator app shows it), or why there is none. */
function TwoFactor({ account }: { account: AccountInfo }) {
  if (account.twoFactor === 'none') return <span className="faint">No 2FA</span>;
  if (account.twoFactor === 'unreadable') return <Badge tone="warn" title="Saved by another Windows user or on another PC">Enter the 2FA key again</Badge>;
  if (account.twoFactor === 'invalid') return <Badge tone="err" title={account.twoFactorError}>2FA key can't make codes</Badge>;
  return <LiveCode accountId={account.id} />;
}

function LiveCode({ accountId }: { accountId: string }) {
  const { data, dataUpdatedAt } = useQuery({
    queryKey: ['account-code', accountId],
    queryFn: () => api.accountCode(accountId),
    // A new one when this one expires.
    refetchInterval: (q) => (q.state.data ? q.state.data.remainingMs + 150 : 5000),
  });
  const now = useNow(1000);
  if (!data) return <span className="faint">…</span>;
  const left = Math.max(0, Math.ceil((data.remainingMs - (now - dataUpdatedAt)) / 1000));
  return (
    <span className="live-code" title="The code the account's authenticator app shows now; routines get a fresh one when they sign in">
      <KeyRound size={13} />
      <span className="mono">
        {data.code.slice(0, Math.ceil(data.code.length / 2))} {data.code.slice(Math.ceil(data.code.length / 2))}
      </span>
      <span className="faint live-code__left">{left} s</span>
    </span>
  );
}

function useNow(every: number): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [every]);
  return now;
}

function AccountDialog({ ws, account, taken, onClose }: { ws: WorkspaceSnapshot; account?: AccountInfo; taken: string[]; onClose: () => void }) {
  // Whose values: the account's (every site), or one site's own.
  const [site, setSite] = useState('');
  const own = site ? account?.siteValues?.[site] : undefined;
  const [name, setName] = useState(account?.name ?? '');
  const [username, setUsername] = useState(account?.username ?? '');
  const [password, setPassword] = useState('');
  const [key, setKey] = useState('');
  const [removeKey, setRemoveKey] = useState(false);
  const save = useAction(api.saveAccount, { success: account ? 'Account saved' : 'Account added' });
  const dropSite = useAction(api.deleteAccountSite, { success: "The account's own values again" });
  const hasKey = account && (site ? !!own?.twoFactor : account.twoFactor !== 'none');
  const pick = (next: string) => {
    setSite(next);
    setUsername((next ? account?.siteValues?.[next]?.username : undefined) ?? account?.username ?? '');
    setPassword('');
    setKey('');
    setRemoveKey(false);
  };
  const submit = () =>
    save.mutate(
      [
        account?.id ?? freeId(slugify(name) || 'account', [...taken, ...ws.accounts.map((a) => a.id)]),
        { name, username, ...(password ? { password } : {}), ...(key.trim() ? { totpKey: key.trim() } : removeKey ? { totpKey: null } : {}), ...(site ? { site } : {}) },
      ],
      { onSuccess: onClose },
    );
  const siteName = ws.environments.find((e) => e.id === site)?.name ?? site;
  return (
    <Modal
      title={account ? `Account · ${account.name}` : 'Add an account'}
      onClose={onClose}
      foot={
        <>
          {site && own && account && (
            <Button variant="ghost" loading={dropSite.isPending} onClick={() => dropSite.mutate([account.id, site], { onSuccess: onClose })}>
              Use the account's own values on {siteName}
            </Button>
          )}
          <Button variant="primary" onClick={submit} loading={save.isPending} disabled={!name.trim() || !username.trim() || (!account && !password)}>
            {account ? 'Save' : 'Add'}
          </Button>
        </>
      }
    >
      <form className="stack" onSubmit={(e) => (e.preventDefault(), submit())}>
        {account && ws.environments.length > 0 && (
          <Field label="Values for">
            <select className="select" value={site} onChange={(e) => pick(e.target.value)}>
              <option value="">Every site (the account's own)</option>
              {ws.environments.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                  {account.siteValues?.[e.id] ? ' (its own values)' : ''}
                </option>
              ))}
            </select>
          </Field>
        )}
        {site && <p className="faint project-help">What you fill in here is used on {siteName} only; what you leave empty stays the account's own.</p>}
        {!site && (
          <Field label="Name (how routines refer to it)">
            <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Anna (sender)" />
          </Field>
        )}
        <Field label="Username or e-mail">
          <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
        </Field>
        <Field label="Password">
          <input
            className="input"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
            placeholder={site ? (own?.password ? 'Unchanged (its own)' : "The account's own") : account?.password === 'set' ? 'Unchanged' : ''}
          />
        </Field>
        <Field label="2FA key (if it signs in with a code)">
          <input
            className="input mono"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            disabled={removeKey}
            placeholder={site && !own?.twoFactor ? "The account's own" : hasKey ? 'Unchanged' : 'e.g. JBSWY3DPEHPK3PXP, or the otpauth:// link'}
          />
        </Field>
        <p className="faint project-help">
          The setup key shown when two-step sign-in was turned on for this account ("can't scan the code? enter this key"), or the QR code's otpauth:// link. PlaywriteTester makes the codes the way an authenticator app does. The password and the key are kept encrypted, readable only by your Windows user on this PC.
        </p>
        {hasKey && (
          <label className="row" style={{ cursor: 'pointer' }}>
            <input type="checkbox" checked={removeKey} onChange={(e) => setRemoveKey(e.target.checked)} />
            Remove the 2FA key (it signs in without a code)
          </label>
        )}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

/** The id itself when free, else id-2, id-3… */
function freeId(base: string, taken: string[]): string {
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}
