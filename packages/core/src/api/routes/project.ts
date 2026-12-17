// The Project page: accounts (whether their password and 2FA key are set,
// their codes) and sites; sizes, added where routines and test plans pick them.
import { accountSecret, type AccountConfig, type AccountInfo, type TwoFactorCode } from '@pwt/shared';
import { parseTotpKey } from '@pwt/shared/instrument';
import type { FastifyInstance } from 'fastify';
import { addSize, removeDevice } from '../../config/devices-file.ts';
import { removeAccount, removeAccountSite, removeSite, saveAccount, saveAccountSite, saveSite } from '../../config/project-files.ts';
import { BadRequestError, ConflictError, NotFoundError } from '../../errors.ts';
import type { ApiDeps } from '../deps.ts';
import { Bodies, parse } from '../validate.ts';

export function projectRoutes(app: FastifyInstance, deps: ApiDeps) {
  const { secrets, codes } = deps;

  const info = (account: AccountConfig): AccountInfo => {
    const unreadable = secrets.unreadable();
    const password = accountSecret(account.id, 'password');
    const key = accountSecret(account.id, 'totp');
    let twoFactor: AccountInfo['twoFactor'] = 'none';
    let twoFactorError: string | undefined;
    if (unreadable.includes(key)) twoFactor = 'unreadable';
    else if (secrets.get(key) !== undefined) {
      try {
        codes.key(account.id);
        twoFactor = 'set';
      } catch (err) {
        twoFactor = 'invalid';
        twoFactorError = (err as Error).message;
      }
    }
    // Sites with their own values: an entry under sites:, or a password or 2FA key "…@<site>".
    const ws = deps.workspace();
    const siteValues: NonNullable<AccountInfo['siteValues']> = {};
    for (const site of ws.environments.keys()) {
      const own = account.sites?.[site];
      const hasPassword = secrets.has(`${password}@${site}`);
      const hasKey = secrets.has(`${key}@${site}`);
      if (own || hasPassword || hasKey) siteValues[site] = { ...(own?.username ? { username: own.username } : {}), password: hasPassword, twoFactor: hasKey };
    }
    return {
      ...account,
      password: secrets.get(password) !== undefined ? 'set' : unreadable.includes(password) ? 'unreadable' : 'missing',
      twoFactor,
      ...(twoFactorError ? { twoFactorError } : {}),
      ...(Object.keys(siteValues).length ? { siteValues } : {}),
    };
  };
  const account = (id: string) => {
    const found = deps.workspace().accounts.get(id);
    if (!found) throw new NotFoundError(`no account "${id}"`);
    return found;
  };

  // ── accounts ─────────────────────────────────────────────────────────────

  app.get('/api/accounts', async () => [...deps.workspace().accounts.values()].map(info));

  /**
   * Adds or changes an account; a password or 2FA key left out stays as it is,
   * a null key is removed. With `site`: that site's own values (its username,
   * password, 2FA key); the account's stay as they are.
   */
  app.put<{ Params: { id: string } }>('/api/accounts/:id', async (req) => {
    const body = parse(Bodies.account, req.body);
    // A key that can't make codes is refused before anything is saved.
    if (body.totpKey) {
      try {
        parseTotpKey(body.totpKey);
      } catch (err) {
        throw new BadRequestError((err as Error).message);
      }
    }
    if (body.site) {
      const { site } = body;
      saveAccountSite(deps.workspace(), req.params.id, site, body.username);
      if (body.password) secrets.set(`${accountSecret(req.params.id, 'password')}@${site}`, body.password);
      if (body.totpKey) secrets.set(`${accountSecret(req.params.id, 'totp')}@${site}`, body.totpKey.trim());
      if (body.totpKey === null) secrets.deleteExact([`${accountSecret(req.params.id, 'totp')}@${site}`]);
      await deps.reloadWorkspace();
      return info(account(req.params.id));
    }
    const saved = saveAccount(deps.workspace(), { id: req.params.id, name: body.name, username: body.username });
    if (body.password) secrets.set(accountSecret(saved.id, 'password'), body.password);
    if (body.totpKey) secrets.set(accountSecret(saved.id, 'totp'), body.totpKey.trim());
    if (body.totpKey === null) secrets.deleteExact([accountSecret(saved.id, 'totp')]);
    await deps.reloadWorkspace();
    return info(account(saved.id));
  });

  /** The account's own values on this site again: the site's own go. */
  app.delete<{ Params: { id: string; site: string } }>('/api/accounts/:id/sites/:site', async (req) => {
    const { id, site } = req.params;
    removeAccountSite(deps.workspace(), id, site);
    secrets.deleteExact([`${accountSecret(id, 'password')}@${site}`, `${accountSecret(id, 'totp')}@${site}`]);
    await deps.reloadWorkspace();
    return info(account(id));
  });

  app.delete<{ Params: { id: string } }>('/api/accounts/:id', async (req) => {
    removeAccount(deps.workspace(), req.params.id);
    secrets.delete(accountSecret(req.params.id, 'password'));
    secrets.delete(accountSecret(req.params.id, 'totp'));
    await deps.reloadWorkspace();
    return { ok: true };
  });

  /** The code the account's authenticator app shows now. */
  app.get<{ Params: { id: string } }>('/api/accounts/:id/code', async (req): Promise<TwoFactorCode> => {
    account(req.params.id);
    let code: ReturnType<typeof codes.current>;
    try {
      code = codes.current(req.params.id);
    } catch (err) {
      throw new BadRequestError((err as Error).message);
    }
    if (!code) throw new NotFoundError(`the account "${req.params.id}" has no 2FA key`);
    return code;
  });

  /**
   * A code to sign in with, never handed out before (routine runs ask for it;
   * it may wait for the next one). A run says which: its size then shows the wait.
   */
  app.post<{ Params: { id: string }; Body: { runId?: string; device?: string } | undefined }>('/api/accounts/:id/code', async (req) => {
    const who = account(req.params.id);
    const { runId, device } = req.body ?? {};
    const wait = codes.waitMs(req.params.id);
    const show = (on: boolean) => {
      if (!runId || !device) return;
      try {
        deps.runs.setWaiting(runId, device, on ? { text: `waiting for ${who.name}'s next 2FA code (a code works only once)`, until: Date.now() + wait } : undefined);
      } catch {
        /* not a run of this daemon */
      }
    };
    if (wait > 0) show(true);
    try {
      return { code: await codes.fresh(req.params.id) };
    } finally {
      if (wait > 0) show(false);
    }
  });

  // ── sites, sizes ─────────────────────────────────────────────────────────

  app.put<{ Params: { id: string } }>('/api/sites/:id', async (req) => {
    const body = parse(Bodies.site, req.body);
    saveSite(deps.workspace(), { id: req.params.id, ...body });
    await deps.reloadWorkspace();
    return deps.workspace().environments.get(req.params.id);
  });

  app.delete<{ Params: { id: string } }>('/api/sites/:id', async (req) => {
    const state = deps.orchestrator.getState();
    removeSite(deps.workspace(), req.params.id, state.envId === req.params.id && state.status !== 'idle');
    await deps.reloadWorkspace();
    return { ok: true };
  });

  app.post('/api/sizes', async (req) => {
    const device = addSize(deps.paths.workspace, parse(Bodies.size, req.body));
    await deps.reloadWorkspace();
    return device;
  });

  app.delete<{ Params: { id: string } }>('/api/sizes/:id', async (req) => {
    const ws = deps.workspace();
    const device = ws.devices.get(req.params.id);
    if (!device) throw new NotFoundError(`no size "${req.params.id}"`);
    const users = [
      ...[...ws.flows.values()].filter((f) => f.flow.sizes?.includes(device.id)).map((f) => `the routine "${f.flow.name}"`),
      ...ws.checkList.filter((c) => c.devices.includes(device.id)).map((c) => `the test plan "${c.name}"`),
    ];
    if (users.length) throw new ConflictError(`${device.name} is used by ${users.join(', ')}: take it out there first`);
    removeDevice(deps.paths.workspace, device.id);
    await deps.reloadWorkspace();
    return { ok: true };
  });
}
