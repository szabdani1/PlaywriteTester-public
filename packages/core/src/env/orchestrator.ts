// Environments: starting a set of projects' services in order (process or
// Compose), stopping them, resetting data.
import path from 'node:path';
import type { EnvState, ProjectCheckout, ProjectConfig, ServiceConfig, ServiceState } from '@pwt/shared';
import type { Workspace } from '../config/workspace.ts';
import type { EventBus } from '../events.ts';
import type { LogHub, Logger } from '../logs.ts';
import type { Paths } from '../paths.ts';
import { prepareCheckout } from './git.ts';
import { probe, waitHealthy } from './health.ts';
import { describePortOwner, type ProcessRegistry } from './proc.ts';
import { composeHookEnv, runnerFor, type RunnerContext, type RunningService } from './runners.ts';
import { ConflictError } from '../errors.ts';

interface Deps {
  workspace: () => Workspace;
  paths: Paths;
  logs: LogHub;
  bus: EventBus;
  procs: ProcessRegistry;
}

interface PlannedService {
  project: ProjectConfig;
  service: ServiceConfig;
  key: string;
}

const IDLE: EnvState = { envId: null, status: 'idle', checkouts: [], services: [] };

function healthcheckPort(hc: { url?: string; port?: number }): number | undefined {
  if (hc.port) return hc.port;
  if (!hc.url) return undefined;
  try {
    const u = new URL(hc.url);
    return Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  } catch {
    return undefined;
  }
}

/**
 * Runs exactly one environment at a time: checks out the selected branches,
 * starts services in dependency order, waits for health checks, and tears it
 * all down again.
 */
export class EnvironmentOrchestrator {
  private state: EnvState = IDLE;
  private running = new Map<string, RunningService>();
  private activation?: { abort: AbortController; done: Promise<void> };
  private busy = false;
  private log: Logger;

  constructor(private deps: Deps) {
    this.log = deps.logs.scoped('env');
  }

  getState(): EnvState {
    return this.state;
  }

  /** Starts an environment (stopping the current one first). Returns once startup has begun. */
  activate(envId: string, branchOverrides: Record<string, string> = {}): void {
    const env = this.deps.workspace().environments.get(envId);
    if (!env) throw new Error(`unknown environment "${envId}"`);
    if (this.busy) throw new ConflictError('an environment operation is already in progress');

    const abort = new AbortController();
    const done = this.exclusive(async () => {
      await this.teardown();
      await this.startEnvironment(envId, branchOverrides, abort.signal);
    }).catch((err) => this.log.error(`activation failed: ${(err as Error).message}`));
    this.activation = { abort, done };
  }

  /** Stops the active environment, cancelling a startup that is still in progress. */
  async stop(): Promise<void> {
    if (this.activation) {
      this.activation.abort.abort();
      await this.activation.done;
      this.activation = undefined;
    }
    await this.exclusive(() => this.teardown());
  }

  /** Runs the `reset` hook of every project in the active environment. */
  async reset(): Promise<void> {
    if (!this.state.envId) throw new ConflictError('no environment is active');
    await this.exclusive(async () => {
      const ws = this.deps.workspace();
      this.update({ resetting: true });
      try {
        let ran = 0;
        for (const checkout of this.state.checkouts) {
          const hook = ws.projects.get(checkout.projectId)?.hooks.reset;
          if (!hook) continue;
          ran++;
          this.log.info(`${checkout.projectId}: reset → ${hook}`);
          const project = ws.projects.get(checkout.projectId)!;
          await this.deps.procs.run(hook, {
            cwd: checkout.path,
            env: this.hookEnv(project, checkout),
            source: `${checkout.projectId}/reset`,
            stderrLevel: 'info',
          });
        }
        if (ran === 0) this.log.warn('no project in this environment defines a reset hook');
        else this.log.info('data reset complete');
      } catch (err) {
        this.log.error(`reset failed: ${(err as Error).message}`);
        throw err;
      } finally {
        this.update({ resetting: false });
      }
    });
  }

  // ── internals ────────────────────────────────────────────────────────────

  /**
   * What a project's hooks (seed, reset) see: the same variables as its
   * services (ports, URLs, credentials), where the app is, and the compose
   * project of its compose service (a plain `docker compose exec …` reaches it).
   */
  private hookEnv(project: ProjectConfig, checkout: ProjectCheckout): Record<string, string> {
    return {
      PWT_ENV: this.state.envId!,
      PWT_BRANCH: checkout.branch,
      PWT_ENTRY_URL: this.deps.workspace().environments.get(this.state.envId!)?.entryUrl ?? '',
      ...Object.assign({}, ...project.services.map((s) => s.env)),
      ...composeHookEnv(project, checkout.path),
    };
  }

  private async startEnvironment(envId: string, overrides: Record<string, string>, signal: AbortSignal) {
    const ws = this.deps.workspace();
    const env = ws.environments.get(envId)!;
    const plan = this.plan(ws, Object.keys(env.projects));

    this.state = {
      envId,
      status: 'starting',
      startedAt: Date.now(),
      checkouts: [],
      services: plan.map(({ project, service, key }) => ({
        key,
        projectId: project.id,
        serviceId: service.id,
        name: service.name ?? service.id,
        runner: service.runner,
        status: 'pending',
        url: service.url,
      })),
    };
    this.emit();
    this.log.info(`starting environment "${env.name}"`);

    try {
      for (const [projectId, selection] of Object.entries(env.projects)) {
        signal.throwIfAborted();
        const project = ws.projects.get(projectId);
        if (!project) throw new Error(`unknown project "${projectId}"`);
        const branch = overrides[projectId] ?? selection.branch;
        const checkout = await prepareCheckout(project, branch, this.deps.paths.checkouts, this.log);
        this.update({ checkouts: [...this.state.checkouts, checkout] });
      }

      for (const item of plan) {
        signal.throwIfAborted();
        await this.startService(item, envId, signal);
      }
      // Seed hooks: once the services are up, e.g. test data in a fresh database.
      for (const checkout of this.state.checkouts) {
        const project = ws.projects.get(checkout.projectId)!;
        if (!project.hooks.seed) continue;
        signal.throwIfAborted();
        this.log.info(`${project.id}: seed → ${project.hooks.seed}`);
        try {
          await this.deps.procs.run(project.hooks.seed, { cwd: checkout.path, env: this.hookEnv(project, checkout), source: `${project.id}/seed`, stderrLevel: 'info' });
        } catch (err) {
          throw new Error(`${project.id}: the seed hook failed (${(err as Error).message})`);
        }
      }
      // A deployed site (nothing runs locally): it has to answer.
      if (Object.keys(env.projects).length === 0) {
        this.log.info(`checking ${env.entryUrl}…`);
        try {
          await waitHealthy({ url: env.entryUrl, timeoutSec: 20 }, signal);
        } catch (err) {
          if (signal.aborted) throw err;
          throw new Error(`${env.entryUrl} does not answer (is the site up, and reachable from this computer?)`);
        }
      }
      this.update({ status: 'running' });
      this.log.info(`environment "${env.name}" is up`);
    } catch (err) {
      const message = signal.aborted ? 'startup cancelled' : (err as Error).message;
      this.update({ status: 'failed', error: message });
      this.log.error(message);
    }
  }

  private async startService({ project, service, key }: PlannedService, envId: string, signal: AbortSignal) {
    const checkout = this.state.checkouts.find((c) => c.projectId === project.id)!;
    const ctx: RunnerContext = {
      project,
      checkout,
      cwd: path.resolve(checkout.path, service.cwd),
      env: { PWT_ENV: envId, PWT_BRANCH: checkout.branch, ...service.env },
      source: key,
      log: this.log,
      procs: this.deps.procs,
      runDir: this.deps.paths.run,
    };
    const runner = runnerFor(service);

    try {
      this.setService(key, { status: 'preparing', message: undefined });
      await runner.prepare?.(service, ctx);

      // If the health check passes before we started anything, another process owns
      // the port: starting would either crash (EADDRINUSE) or test the wrong server.
      if (service.healthcheck && (await probe(service.healthcheck))) {
        const port = healthcheckPort(service.healthcheck);
        const owner = port ? await describePortOwner(port) : undefined;
        throw new Error(
          `${service.healthcheck.url ?? `port ${port}`} already answers before the service was started.` +
            (owner ? ` Port ${port} is used by ${owner}.` : '') +
            ' Stop that process or change the port.',
        );
      }

      this.setService(key, { status: 'starting' });
      const running = await runner.start(service, ctx);
      this.running.set(key, running);

      // Stop waiting for health if the service dies or startup is cancelled.
      const died = new AbortController();
      const onAbort = () => died.abort();
      signal.addEventListener('abort', onAbort);
      running.exited.then((reason) => {
        died.abort();
        if (this.running.get(key) !== running) return; // stopped on purpose
        this.running.delete(key);
        this.setService(key, { status: 'failed', message: reason });
        if (this.state.status === 'running') this.update({ status: 'degraded' });
        this.log.error(`${key}: ${reason}`);
      });

      try {
        if (service.healthcheck) {
          await waitHealthy(service.healthcheck, died.signal);
          this.setService(key, { status: 'healthy' });
        } else {
          this.setService(key, { status: 'running' });
        }
      } finally {
        signal.removeEventListener('abort', onAbort);
      }
    } catch (err) {
      const current = this.state.services.find((s) => s.key === key);
      const message =
        current?.status === 'failed' && current.message ? current.message : (err as Error).message;
      this.setService(key, { status: 'failed', message });
      throw new Error(`${key}: ${message}`);
    }
  }

  private async teardown() {
    if (!this.state.envId) return;
    this.update({ status: 'stopping' });
    const keys = [...this.running.keys()].reverse();
    for (const key of keys) {
      const svc = this.running.get(key)!;
      this.running.delete(key);
      this.setService(key, { status: 'stopping' });
      try {
        await svc.stop();
      } catch (err) {
        this.log.warn(`${key}: stop failed: ${(err as Error).message}`);
      }
      this.setService(key, { status: 'stopped' });
    }
    this.log.info('environment stopped');
    this.state = IDLE;
    this.emit();
  }

  /** Orders all services of the given projects so dependencies start first. */
  private plan(ws: Workspace, projectIds: string[]): PlannedService[] {
    const all = new Map<string, PlannedService>();
    for (const projectId of projectIds) {
      const project = ws.projects.get(projectId);
      if (!project) continue;
      for (const service of project.services) {
        all.set(`${project.id}/${service.id}`, { project, service, key: `${project.id}/${service.id}` });
      }
    }
    const ordered: PlannedService[] = [];
    const visiting = new Set<string>();
    const visit = (key: string, from?: string) => {
      const item = all.get(key);
      if (!item) throw new Error(`${from}: dependency "${key}" is not part of this environment`);
      if (ordered.includes(item)) return;
      if (visiting.has(key)) throw new Error(`dependency cycle at "${key}"`);
      visiting.add(key);
      for (const dep of item.service.dependsOn) visit(dep.includes('/') ? dep : `${item.project.id}/${dep}`, key);
      visiting.delete(key);
      ordered.push(item);
    };
    for (const key of all.keys()) visit(key);
    return ordered;
  }

  private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (this.busy) throw new ConflictError('an environment operation is already in progress');
    this.busy = true;
    try {
      return await fn();
    } finally {
      this.busy = false;
    }
  }

  private setService(key: string, patch: Partial<ServiceState>) {
    this.update({ services: this.state.services.map((s) => (s.key === key ? { ...s, ...patch } : s)) });
  }

  private update(patch: Partial<EnvState>) {
    this.state = { ...this.state, ...patch };
    this.emit();
  }

  private emit() {
    this.deps.bus.emit({ type: 'env.state', state: this.state });
  }
}
