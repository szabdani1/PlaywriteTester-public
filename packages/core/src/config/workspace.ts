// An app's workspace: loading and checking every file in its folder
// (workspace/apps/<app>/) and the shared sizes, and what the UI gets of it.
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  AccountsFileSchema,
  CheckSchema,
  DevicesFileSchema,
  EnvironmentSchema,
  FlowSchema,
  ProjectSchema,
  type AccountConfig,
  type CheckConfig,
  type ConfigIssue,
  type DeviceConfig,
  type EnvironmentConfig,
  type FlowConfig,
  type ProjectConfig,
  type ResolvedDevice,
  type RoutineInfo,
  type AppEntry,
  type WorkspaceSnapshot,
  AppSchema,
  unknownTokens,
  variantStart,
} from '@pwt/shared';
import { parse as parseYaml, stringify as toYaml } from 'yaml';
import { z } from 'zod';
import { DEFAULT_DEVICES, resolveDevice } from './devices.ts';
import { listArchived } from './archive.ts';

/**
 * The picked app's configuration, loaded from its folder:
 *
 *   workspace/
 *     devices.yaml          the sizes routines run on (every app's)
 *   workspace/apps/<app>/
 *     app.yaml              its name
 *     accounts.yaml         the accounts routines sign in as (their passwords and 2FA keys are secrets)
 *     projects/*.yaml       one project (repo + how to run its services) per file
 *     environments/*.yaml   one environment per file: a site (its URL), or projects started on this PC
 *     routines/**.spec.ts   Playwright routines (code)
 *     flows/*.yaml          recorded routines (steps), made in the app's editor
 *     plans/*.yaml         test plans: routines run in order
 *     archive/              archived routines and test plans (ignored, restorable)
 *
 * Invalid files never crash the daemon; they show up as issues in the UI.
 */
export class Workspace {
  /** The app: its folder's name, and its name. */
  readonly app: AppEntry;
  readonly projects = new Map<string, ProjectConfig>();
  readonly environments = new Map<string, EnvironmentConfig>();
  /** Which file each environment is in. */
  readonly environmentFiles = new Map<string, string>();
  readonly devices = new Map<string, ResolvedDevice>();
  /** workspace/accounts.yaml, in file order. */
  readonly accounts = new Map<string, AccountConfig>();
  readonly routines: RoutineInfo[] = [];
  /** Recorded flows by id, with the file each came from. */
  readonly flows = new Map<string, { flow: FlowConfig; file: string }>();
  /** workspace/plans/*.yaml (the test plans) in file order. */
  readonly checkList: CheckConfig[] = [];
  /** Which file each check is in. */
  readonly checkFiles = new Map<string, string>();
  readonly issues: ConfigIssue[] = [];

  private constructor(
    /** The app's folder. */
    readonly root: string,
    readonly dataDir: string,
    /** Where the shared sizes are (devices.yaml); the app's folder when it stands alone. */
    readonly sharedRoot: string,
  ) {
    let name = path.basename(root);
    try {
      name = AppSchema.parse(parseYaml(readFileSync(path.join(root, 'app.yaml'), 'utf8'))).name;
    } catch {
      /* no app.yaml: named after its folder */
    }
    this.app = { id: path.basename(root), name };
  }

  static load(root: string, dataDir: string, sharedRoot = root): Workspace {
    const ws = new Workspace(root, dataDir, sharedRoot);
    ws.loadAll();
    return ws;
  }

  /** What the UI gets (the API adds every app). */
  snapshot(): Omit<WorkspaceSnapshot, 'apps'> {
    return {
      app: this.app,
      root: this.root,
      dataDir: this.dataDir,
      projects: [...this.projects.values()],
      environments: [...this.environments.values()],
      devices: [...this.devices.values()],
      routines: this.routines,
      checks: this.checkList,
      archived: listArchived(this.root),
      issues: this.issues,
      accounts: [...this.accounts.values()],
    };
  }

  // ── loading ──────────────────────────────────────────────────────────────

  private loadAll() {
    if (!existsSync(this.root)) {
      this.issue(this.root, 'workspace folder does not exist');
      return;
    }

    for (const file of this.yamlFiles('projects')) {
      const project = this.parseFile(file, ProjectSchema);
      if (!project) continue;
      if (this.projects.has(project.id)) {
        this.issue(file, `duplicate project id "${project.id}"`);
        continue;
      }
      project.repo.path = path.resolve(this.root, project.repo.path);
      if (!existsSync(project.repo.path)) this.issue(file, `repo path not found: ${project.repo.path}`);
      this.projects.set(project.id, project);
    }

    for (const file of this.yamlFiles('environments')) {
      const env = this.parseFile(file, EnvironmentSchema);
      if (!env) continue;
      if (this.environments.has(env.id)) {
        this.issue(file, `duplicate environment id "${env.id}"`);
        continue;
      }
      for (const projectId of Object.keys(env.projects)) {
        if (!this.projects.has(projectId)) this.issue(file, `unknown project "${projectId}"`);
      }
      this.environments.set(env.id, env);
      this.environmentFiles.set(env.id, file);
    }

    this.loadDevices();
    this.loadAccounts();
    this.validateDependencies();
    this.discoverRoutines();
    this.loadFlows();
    this.loadChecks();
  }

  /** A check by id. */
  check(id: string): CheckConfig | undefined {
    return this.checkList.find((c) => c.id === id);
  }

  private loadChecks() {
    for (const checkFile of this.yamlFiles('plans')) {
      const check = this.parseFile(checkFile, CheckSchema);
      if (!check) continue;
      if (this.checkFiles.has(check.id)) {
        this.issue(checkFile, `duplicate check id "${check.id}"`);
        continue;
      }
      this.checkList.push(check);
      this.checkFiles.set(check.id, checkFile);
    }
    const routineIds = new Set(this.routines.map((r) => r.id));
    const archived = new Set(listArchived(this.root).map((a) => a.id));
    for (const check of this.checkList) {
      const where = this.checkFiles.get(check.id)!;
      for (const entry of check.routines) {
        const id = typeof entry === 'string' ? entry : entry.routine;
        if (!routineIds.has(id) && !archived.has(id)) this.issue(where, `routines: unknown routine "${id}"`);
      }
      for (const d of check.devices) if (!this.devices.has(d)) this.issue(where, `unknown size "${d}"`);
      for (const re of check.invariants?.ignoreConsole ?? []) {
        try {
          new RegExp(re);
        } catch {
          this.issue(where, `invariants.ignoreConsole: not a valid regular expression: ${re}`);
        }
      }
    }
  }

  private loadFlows() {
    for (const file of this.yamlFiles('flows')) {
      const flow = this.parseFile(file, FlowSchema);
      if (!flow) continue;
      if (this.flows.has(flow.id)) {
        this.issue(file, `duplicate flow id "${flow.id}"`);
        continue;
      }
      this.checkRoutineParts(file, flow);
      this.flows.set(flow.id, { flow, file });
      this.routines.push({
        id: `flow/${flow.id}`,
        name: flow.name,
        file,
        kind: 'flow',
        flowId: flow.id,
        stepCount: flow.steps.filter((s) => s.action !== 'checkpoint').length,
        ...(flow.sizes?.length ? { sizes: flow.sizes } : {}),
        ...(flow.input ? { input: flow.input } : {}),
        ...(flow.variants?.length ? { variants: flow.variants.length } : {}),
        ...(flow.inputs?.length ? { inputs: flow.inputs } : {}),
      });
    }
  }

  /** A routine's variables, sizes and variants fit together. */
  private checkRoutineParts(file: string, flow: FlowConfig) {
    const names = new Set((flow.inputs ?? []).map((i) => i.name));
    if (names.size < (flow.inputs ?? []).length) this.issue(file, 'two variables have the same name');
    const accounts = [...this.accounts.keys()];
    const meaningless = (where: string, text: string) => {
      for (const token of unknownTokens(text, accounts)) this.issue(file, `${where} has {${token}}, which means nothing ({run}, {date}, {time}, {<account>.username}, {<account>.password}, {<account>.code})`);
    };
    for (const input of flow.inputs ?? []) meaningless(`the variable "${input.name}"`, input.value);
    const steps = [...flow.steps, ...(flow.variants ?? []).flatMap((v) => v.expect)];
    for (const step of steps) {
      if ('input' in step && step.input !== undefined && !names.has(step.input)) this.issue(file, `a step uses the variable "${step.input}", which the routine doesn't have`);
      if (step.action === 'fill' && step.value) meaningless('a step', step.value);
    }
    for (const size of flow.sizes ?? []) if (!this.devices.has(size)) this.issue(file, `sizes: unknown size "${size}"`);
    const ids = new Set<string>();
    for (const variant of flow.variants ?? []) {
      if (ids.has(variant.id)) this.issue(file, `two variants have the id "${variant.id}"`);
      ids.add(variant.id);
      if (variantStart(flow, variant) < 0) this.issue(file, `the variant "${variant.name}": no step makes ${variant.changes.map((c) => c.request).join(' or ')} (replay the routine so its steps note their requests)`);
    }
  }

  private loadAccounts() {
    const file = path.join(this.root, 'accounts.yaml');
    if (!existsSync(file)) return;
    for (const account of this.parseFile(file, AccountsFileSchema)?.accounts ?? []) {
      if (this.accounts.has(account.id)) this.issue(file, `duplicate account id "${account.id}"`);
      else this.accounts.set(account.id, account);
    }
  }

  private loadDevices() {
    const file = path.join(this.sharedRoot, 'devices.yaml');
    let configs: DeviceConfig[] = DEFAULT_DEVICES;
    if (existsSync(file)) configs = this.parseFile(file, DevicesFileSchema)?.devices ?? DEFAULT_DEVICES;
    for (const cfg of configs) {
      try {
        if (this.devices.has(cfg.id)) throw new Error(`duplicate device id "${cfg.id}"`);
        this.devices.set(cfg.id, resolveDevice(cfg));
      } catch (err) {
        this.issue(file, (err as Error).message);
      }
    }
  }

  private validateDependencies() {
    for (const project of this.projects.values()) {
      for (const service of project.services) {
        for (const dep of service.dependsOn) {
          const [projectId, serviceId] = dep.includes('/') ? dep.split('/') : [project.id, dep];
          const target = this.projects.get(projectId!)?.services.find((s) => s.id === serviceId);
          if (!target) this.issue(`projects/${project.id}`, `service "${service.id}" depends on unknown "${dep}"`);
        }
      }
    }
  }

  private discoverRoutines() {
    const dir = path.join(this.root, 'routines');
    if (!existsSync(dir)) return;
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.spec\.(ts|js|mjs)$/.test(f))
      .sort();
    for (const rel of files) {
      const id = rel.replace(/\\/g, '/').replace(/\.spec\.(ts|js|mjs)$/, '');
      const name = path
        .basename(id)
        .replace(/[-_.]+/g, ' ')
        .replace(/^\w/, (c) => c.toUpperCase());
      this.routines.push({ id, name, file: path.join(dir, rel), kind: 'spec' });
    }
  }

  // ── helpers ──────────────────────────────────────────────────────────────

  private yamlFiles(sub: string): string[] {
    const dir = path.join(this.root, sub);
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => /\.ya?ml$/.test(f))
      .sort()
      .map((f) => path.join(dir, f));
  }

  private parseFile<S extends z.ZodType>(file: string, schema: S): z.output<S> | undefined {
    let raw: unknown;
    try {
      raw = parseYaml(readFileSync(file, 'utf8'));
    } catch (err) {
      this.issue(file, `YAML error: ${(err as Error).message}`);
      return undefined;
    }
    const result = schema.safeParse(raw);
    if (!result.success) {
      this.issue(file, z.prettifyError(result.error));
      return undefined;
    }
    return result.data;
  }

  private issue(file: string, message: string) {
    // Named from the app's folder (flows/x.yaml); the shared sizes from the workspace (devices.yaml).
    const from = path.isAbsolute(file) && !file.startsWith(this.root) ? this.sharedRoot : this.root;
    this.issues.push({ file: path.isAbsolute(file) ? path.relative(from, file) || file : file, message });
  }
}

/** A test plan's file text. */
export function checkFileText(check: object): string {
  return `# Test plan: routines run in order. Edit in PlaywriteTester (Test plans) or by hand.\n${toYaml(check)}`;
}

/** workspace/plans/, before a test plan file is written. */
export function ensureCheckFiles(ws: Workspace) {
  mkdirSync(path.join(ws.root, 'plans'), { recursive: true });
}
