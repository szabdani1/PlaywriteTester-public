// The apps tested here: one folder each under workspace/apps/ (its sites,
// accounts, routines, test plans and secrets), and which one is picked (the pages
// show its things), remembered in the data folder.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { AppSchema, type AppEntry } from '@pwt/shared';
import { parse as parseYaml, stringify } from 'yaml';
import { BadRequestError, NotFoundError } from '../errors.ts';

export class Apps {
  private readonly dir: string;
  private readonly choice: string;

  constructor(
    /** The workspace folder (sizes are shared there; apps in apps/). */
    readonly root: string,
    dataDir: string,
  ) {
    this.dir = path.join(root, 'apps');
    this.choice = path.join(dataDir, 'app.json');
    // Always at least one app to work in.
    if (this.list().length === 0) this.create('My app');
  }

  list(): AppEntry[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && /^[a-z0-9][a-z0-9._-]*$/.test(e.name))
      .map((e) => ({ id: e.name, name: nameOf(path.join(this.dir, e.name)) ?? e.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The picked app's id (the first one when none is picked, or the picked one is gone). */
  current(): string {
    const apps = this.list();
    let picked: string | undefined;
    try {
      picked = (JSON.parse(readFileSync(this.choice, 'utf8')) as { app?: string }).app;
    } catch {
      /* none picked yet */
    }
    return apps.find((a) => a.id === picked)?.id ?? apps[0]!.id;
  }

  folder(id: string): string {
    return path.join(this.dir, id);
  }

  use(id: string) {
    if (!this.list().some((a) => a.id === id)) throw new NotFoundError(`no app "${id}"`);
    writeFileSync(this.choice, JSON.stringify({ app: id }));
  }

  /** A new app (its folder and app.yaml); its id comes from its name. */
  create(name: string): AppEntry {
    const clean = name.trim();
    if (!clean) throw new BadRequestError('give the app a name');
    const base = clean.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'app';
    let id = base;
    for (let n = 2; existsSync(this.folder(id)); n++) id = `${base}-${n}`;
    mkdirSync(this.folder(id), { recursive: true });
    writeFileSync(path.join(this.folder(id), 'app.yaml'), `# An app tested here: its sites, accounts, routines and test plans are in this folder.\n${stringify({ name: clean })}`);
    return { id, name: clean };
  }
}

/** The name in an app's app.yaml, if it has a valid one. */
function nameOf(folder: string): string | undefined {
  try {
    return AppSchema.parse(parseYaml(readFileSync(path.join(folder, 'app.yaml'), 'utf8'))).name;
  } catch {
    return undefined;
  }
}
