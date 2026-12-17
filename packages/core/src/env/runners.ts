// The ways a service runs (ports and adapters): a local process, or a Docker
// Compose stack.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  ComposeServiceConfig,
  ProcessServiceConfig,
  ProjectCheckout,
  ProjectConfig,
  ServiceConfig,
} from '@pwt/shared';
import type { Logger } from '../logs.ts';
import type { ManagedProcess, ProcessRegistry } from './proc.ts';

export interface RunnerContext {
  project: ProjectConfig;
  checkout: ProjectCheckout;
  /** Absolute working directory of the service. */
  cwd: string;
  env: Record<string, string>;
  /** Log source for this service's output, e.g. "shop/web". */
  source: string;
  log: Logger;
  procs: ProcessRegistry;
  runDir: string;
}

export interface RunningService {
  /** Resolves with a reason when the service stops on its own. */
  exited: Promise<string>;
  stop(): Promise<void>;
}

/** A way of running a service. New runners (e.g. a devcontainer runner) implement this. */
export interface ServiceRunner<S extends ServiceConfig = ServiceConfig> {
  /** Optional one-off preparation, like installing dependencies. */
  prepare?(service: S, ctx: RunnerContext): Promise<void>;
  start(service: S, ctx: RunnerContext): Promise<RunningService>;
}

// ── Local process ──────────────────────────────────────────────────────────

const processRunner: ServiceRunner<ProcessServiceConfig> = {
  async prepare(service, ctx) {
    if (!service.install) return;
    const hash = createHash('sha1');
    for (const input of service.install.inputs) {
      const file = path.join(ctx.cwd, input);
      hash.update(existsSync(file) ? readFileSync(file) : `missing:${input}`);
    }
    const digest = hash.digest('hex');
    const stamp = path.join(ctx.runDir, `install-${createHash('sha1').update(ctx.cwd).digest('hex').slice(0, 12)}.txt`);
    if (existsSync(stamp) && readFileSync(stamp, 'utf8') === digest) return;

    ctx.log.info(`${ctx.source}: installing (${service.install.command})`);
    await ctx.procs.run(service.install.command, {
      cwd: ctx.cwd,
      env: ctx.env,
      source: ctx.source,
      stderrLevel: 'info',
    });
    writeFileSync(stamp, digest);
  },

  async start(service, ctx) {
    const proc = ctx.procs.spawn(service.command, [], {
      cwd: ctx.cwd,
      env: ctx.env,
      source: ctx.source,
      shell: true,
    });
    return {
      exited: proc.exited.then((code) => `process exited with code ${code}`),
      stop: () => proc.kill(),
    };
  },
};

// ── Docker compose ─────────────────────────────────────────────────────────
//
// Each compose service runs as its own compose project, pwt-<project>-<service>:
// its containers, networks and volumes never mix with a stack of the same
// files that you run yourself (unless the files pin container names, host
// ports or shared folders).

const execFileAsync = promisify(execFile);

/** The compose project name PlaywriteTester uses for a service. */
export function composeProjectName(projectId: string, serviceId: string): string {
  return `pwt-${projectId}-${serviceId}`.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
}

/**
 * For a project's hooks (reset, seed): COMPOSE_PROJECT_NAME and COMPOSE_FILE
 * of its compose service, so a plain `docker compose exec …` in a hook talks
 * to PlaywriteTester's stack. Only when the project has exactly one.
 */
export function composeHookEnv(project: ProjectConfig, checkoutPath: string): Record<string, string> {
  const compose = project.services.filter((s): s is ComposeServiceConfig => s.runner === 'compose');
  if (compose.length !== 1) return {};
  const service = compose[0]!;
  const dir = path.resolve(checkoutPath, service.cwd);
  return {
    COMPOSE_PROJECT_NAME: composeProjectName(project.id, service.id),
    COMPOSE_FILE: service.files.map((f) => path.resolve(dir, f)).join(path.delimiter),
    COMPOSE_PATH_SEPARATOR: path.delimiter,
  };
}

const composeRunner: ServiceRunner<ComposeServiceConfig> = {
  async prepare(service, ctx) {
    // Docker Desktop not started is the most common reason this fails: say so.
    try {
      await execFileAsync('docker', ['info', '--format', '{{.ServerVersion}}'], { timeout: 30_000, windowsHide: true });
    } catch {
      throw new Error('Docker isn’t running (or isn’t installed): start Docker Desktop, then start the environment again.');
    }
    // Containers left from an earlier session (the app was closed without
    // stopping, or crashed) are ours: stop them, keeping their volumes, so the
    // stack starts fresh instead of looking like someone else's server.
    const base = ['compose', '-p', composeProjectName(ctx.project.id, service.id), ...service.files.flatMap((f) => ['-f', f])];
    const { stdout } = await execFileAsync('docker', [...base, 'ps', '-q'], { cwd: ctx.cwd, env: { ...process.env, ...ctx.env }, timeout: 60_000, windowsHide: true }).catch(() => ({ stdout: '' }));
    if (stdout.trim()) {
      ctx.log.info(`${ctx.source}: stopping containers left from an earlier session`);
      await ctx.procs.run('docker', { cwd: ctx.cwd, env: ctx.env, source: ctx.source, stderrLevel: 'info', args: [...base, 'down', '--remove-orphans'] });
    }
  },

  async start(service, ctx) {
    const projectName = composeProjectName(ctx.project.id, service.id);
    const base = ['compose', '-p', projectName, ...service.files.flatMap((f) => ['-f', f])];
    const opts = { cwd: ctx.cwd, env: ctx.env, source: ctx.source, stderrLevel: 'info' as const };

    // With a health check of our own, that decides when the service is ready.
    // Compose's --wait also fails on one-off containers (migrations, seeding)
    // that finish and exit, so it's only used when there's nothing else to wait on.
    const wait = service.healthcheck ? [] : ['--wait'];
    const upArgs = [...base, 'up', '-d', ...wait, ...(service.build ? ['--build'] : []), ...service.services];
    ctx.log.info(`${ctx.source}: docker ${upArgs.join(' ')}`);
    // Recorded first: if the app stops hard from here on, the next start (or the launcher) takes the stack down.
    ctx.procs.trackCompose({ project: projectName, cwd: ctx.cwd, files: service.files, label: ctx.source });
    await ctx.procs.run('docker', { ...opts, args: upArgs });

    // Follow container logs for as long as the stack runs.
    const follower: ManagedProcess = ctx.procs.spawn(
      'docker',
      [...base, 'logs', '--follow', '--no-color', '--tail', '50', ...service.services],
      opts,
    );

    return {
      exited: follower.exited.then(() => 'containers stopped'),
      stop: async () => {
        await follower.kill();
        await ctx.procs.run('docker', { ...opts, args: [...base, 'down'] });
        ctx.procs.untrackCompose(projectName);
      },
    };
  },
};

export function runnerFor(service: ServiceConfig): ServiceRunner<any> {
  switch (service.runner) {
    case 'process':
      return processRunner;
    case 'compose':
      return composeRunner;
  }
}
