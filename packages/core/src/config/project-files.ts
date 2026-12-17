// The Project page's files: the accounts (accounts.yaml) and the sites
// (environments/<id>.yaml that only have a URL). Sites keep whatever else
// their file says.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { AccountSchema, type AccountConfig } from '@pwt/shared';
import { parseDocument, stringify } from 'yaml';
import { BadRequestError, ConflictError, NotFoundError, parseInput } from '../errors.ts';
import type { Workspace } from './workspace.ts';

const ACCOUNTS_HEADER = `# The accounts routines sign in as, by typing their variables: {<id>.username},
# {<id>.password}, {<id>.code} (a fresh 2FA code). Edit in PlaywriteTester (Project) or by hand.
# Passwords and 2FA keys aren't here: they're secrets, encrypted in secrets.local.yaml
# (account.<id>.password, account.<id>.totp; a site's own: …@<site>). A site's own
# username is under sites: <site>: username.
`;

/** Adds an account, or changes the one with its id (its sites' own values stay); the file keeps the order. */
export function saveAccount(ws: Workspace, input: unknown): AccountConfig {
  const parsed = parseInput(AccountSchema, input);
  const sites = parsed.sites ?? ws.accounts.get(parsed.id)?.sites;
  const account: AccountConfig = { ...parsed, ...(sites && Object.keys(sites).length ? { sites } : {}) };
  if (!Object.keys(account.sites ?? {}).length) delete account.sites;
  const list = [...ws.accounts.values()];
  const at = list.findIndex((a) => a.id === account.id);
  if (at >= 0) list[at] = account;
  else list.push(account);
  writeAccounts(ws.root, list);
  return account;
}

/** A site's own username for an account (undefined: the account's own). */
export function saveAccountSite(ws: Workspace, id: string, site: string, username: string | undefined) {
  const account = ws.accounts.get(id);
  if (!account) throw new NotFoundError(`no account "${id}"`);
  if (!ws.environments.has(site)) throw new NotFoundError(`no site "${site}"`);
  const sites = { ...account.sites };
  sites[site] = username && username !== account.username ? { username } : {};
  saveAccount(ws, { ...account, sites });
}

/** The account's values everywhere again (its site's own username goes; the caller drops the secrets). */
export function removeAccountSite(ws: Workspace, id: string, site: string) {
  const account = ws.accounts.get(id);
  if (!account) throw new NotFoundError(`no account "${id}"`);
  const sites = { ...account.sites };
  delete sites[site];
  saveAccount(ws, { ...account, sites });
}

export function removeAccount(ws: Workspace, id: string) {
  if (!ws.accounts.has(id)) throw new NotFoundError(`no account "${id}"`);
  writeAccounts(
    ws.root,
    [...ws.accounts.values()].filter((a) => a.id !== id),
  );
}

function writeAccounts(root: string, accounts: AccountConfig[]) {
  writeFileSync(path.join(root, 'accounts.yaml'), ACCOUNTS_HEADER + stringify({ accounts }, { lineWidth: 0 }));
}

/** A site: an environment with only a URL (nothing starts on this PC). */
export function saveSite(ws: Workspace, site: { id: string; name: string; url: string }) {
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(site.id)) throw new BadRequestError('a site id has lowercase letters, digits, ".", "_" or "-"');
  if (!site.name.trim()) throw new BadRequestError('give the site a name');
  const url = siteUrl(site.url);
  const existing = ws.environments.get(site.id);
  if (existing && Object.keys(existing.projects).length) throw new ConflictError(`"${existing.name}" starts projects on this PC: change it on the Environments page (Show all pages)`);
  const dir = path.join(ws.root, 'environments');
  const file = ws.environmentFiles.get(site.id) ?? path.join(dir, `${site.id}.yaml`);
  mkdirSync(dir, { recursive: true });
  // An existing file keeps its comments and other settings (its app, read-only…).
  const doc = existsSync(file) ? parseDocument(readFileSync(file, 'utf8')) : parseDocument(`# A site: routines run against its URL. Edit in PlaywriteTester (Project) or by hand.\n${stringify({ id: site.id })}`);
  doc.set('name', site.name.trim());
  doc.set('entryUrl', url);
  writeFileSync(file, doc.toString({ lineWidth: 0 }));
}

export function removeSite(ws: Workspace, id: string, running: boolean) {
  const env = ws.environments.get(id);
  const file = ws.environmentFiles.get(id);
  if (!env || !file) throw new NotFoundError(`no site "${id}"`);
  if (Object.keys(env.projects).length) throw new ConflictError(`"${env.name}" starts projects on this PC: remove it on the Environments page (Show all pages)`);
  if (running) throw new ConflictError(`"${env.name}" is in use: pick another site first`);
  rmSync(file);
}

/** A site's address: http or https, written out in full. */
function siteUrl(text: string): string {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    throw new BadRequestError(`"${text}" isn't a web address (e.g. https://staging.example.com)`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new BadRequestError('a site\'s address starts with https:// or http://');
  return url.href;
}
