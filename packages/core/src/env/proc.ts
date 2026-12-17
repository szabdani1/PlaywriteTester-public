// Child processes: spawning, tracking and stopping them (and what a daemon that
// died left behind).
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { LogHub, Logger } from '../logs.ts';

const execFileAsync = promisify(execFile);
const isWindows = process.platform === 'win32';

/** How often the process trees of running services are re-recorded (Windows). */
const SNAPSHOT_INTERVAL_MS = 15_000;

export interface SpawnOptions {
  cwd: string;
  env?: Record<string, string>;
  /** Log source the output is attributed to. */
  source: string;
  /** Run through the system shell (needed for things like "npm run dev"). */
  shell?: boolean;
  /** Log level for stderr. Many tools write normal progress there. */
  stderrLevel?: 'info' | 'warn';
}

export interface ManagedProcess {
  pid: number;
  child: ChildProcess;
  /** Resolves with the exit code when the process ends (for any reason). */
  exited: Promise<number | null>;
  kill(): Promise<void>;
}

/** A Docker Compose stack the app started (its containers outlive the daemon). */
export interface ComposeProject {
  /** The compose project name (-p). */
  project: string;
  cwd: string;
  files: string[];
  label: string;
}

/** A process identified well enough that a reused PID is never mistaken for it. */
interface ProcessRef {
  pid: number;
  name: string;
  /** Creation time (Windows FILETIME); 0 when unknown. */
  created: number;
}

interface TrackedEntry {
  pid: number;
  image: string;
  label: string;
  /** Last known descendants (Windows), so orphaned grandchildren can be found. */
  descendants: ProcessRef[];
}

/**
 * Spawns and tracks child processes, recorded in `.pwt/run/processes.json`, so
 * that when the daemon dies hard (crash, tsx watch restart, the console closed)
 * the launcher right away, or the next start, can kill what it left behind.
 * Docker Compose stacks are recorded too (`compose.json`): their containers
 * don't die with any process.
 *
 * Windows needs extra care: Node puts children in a job object that dies with
 * the daemon, but grandchildren silently break away from it. "cmd.exe" dies,
 * the real server ("node server.mjs", "vite", …) survives as an orphan. So the
 * full tree of every service is snapshotted periodically and the reaper kills
 * those processes too, after checking name and creation time.
 */
export class ProcessRegistry {
  private file: string;
  private composeFile: string;
  private tracked = new Map<number, TrackedEntry>();
  private composes = new Map<string, ComposeProject>();
  private snapshotTimer?: NodeJS.Timeout;

  constructor(
    runDir: string,
    private logs: LogHub,
    private log: Logger,
  ) {
    this.file = path.join(runDir, 'processes.json');
    this.composeFile = path.join(runDir, 'compose.json');
  }

  trackCompose(project: ComposeProject) {
    this.composes.set(project.project, project);
    this.persistCompose();
  }

  untrackCompose(project: string) {
    this.composes.delete(project);
    this.persistCompose();
  }

  private persistCompose() {
    try {
      writeFileSync(this.composeFile, JSON.stringify([...this.composes.values()], null, 2));
    } catch {
      /* best effort */
    }
  }

  spawn(command: string, args: string[], opts: SpawnOptions): ManagedProcess {
    const child = spawn(command, args, {
      cwd: opts.cwd,
      env: { ...process.env, FORCE_COLOR: '0', ...opts.env },
      shell: opts.shell ?? false,
      windowsHide: true,
      detached: !isWindows, // own process group on POSIX so we can kill the tree
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (!child.pid) throw new Error(`failed to start: ${command}`);
    const pid = child.pid;

    child.stdout?.on('data', this.logs.pipe(opts.source, 'info'));
    child.stderr?.on('data', this.logs.pipe(opts.source, opts.stderrLevel ?? 'warn'));

    const image = isWindows ? (opts.shell ? 'cmd.exe' : `${path.basename(command, '.exe')}.exe`) : command;
    this.track({ pid, image, label: opts.source, descendants: [] });

    const exited = new Promise<number | null>((resolve) => {
      child.once('error', (err) => {
        this.log.error(`${opts.source}: ${err.message}`);
        resolve(null);
      });
      child.once('exit', (code) => resolve(code));
    }).finally(() => this.untrack(pid));

    // The tree usually takes a moment to form (shell → npm → node → …).
    if (isWindows) setTimeout(() => void this.snapshot(), 3000);

    return {
      pid,
      child,
      exited,
      kill: async () => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const gone = () => Promise.race([exited.then(() => true), delay(5000).then(() => false)]);
        const failure = await killTree(pid);
        if (await gone()) return;
        // Still running (the tree changed under taskkill, or a process refused): end what is
        // known of its tree one by one, newest first, then the process itself.
        this.log.warn(`${opts.source}: still running after being stopped${failure ? ` (${failure})` : ''}; ending its processes one by one`);
        await this.snapshot();
        for (const ref of [...(this.tracked.get(pid)?.descendants ?? [])].reverse()) await killTree(ref.pid);
        await killTree(pid);
        if (!(await gone())) this.log.error(`${opts.source}: could not be stopped (pid ${pid}); it is stopped when the app starts next`);
      },
    };
  }

  /** Runs a command to completion; rejects on non-zero exit. */
  async run(command: string, opts: SpawnOptions & { args?: string[] }): Promise<void> {
    const proc = this.spawn(command, opts.args ?? [], { ...opts, shell: opts.shell ?? !opts.args });
    const code = await proc.exited;
    if (code !== 0) throw new Error(`"${command}" exited with code ${code}`);
  }

  /** Kills process trees, and stops Compose stacks, left behind by a daemon that didn't stop cleanly. */
  async reapOrphans(): Promise<void> {
    await this.reapProcesses();
    await this.reapComposes();
  }

  private async reapComposes() {
    let projects: ComposeProject[] = [];
    try {
      if (existsSync(this.composeFile)) projects = JSON.parse(readFileSync(this.composeFile, 'utf8'));
    } catch {
      /* corrupt file: ignore */
    }
    for (const p of projects) {
      this.log.warn(`stopping the containers of ${p.label} left running (compose project ${p.project})`);
      const args = ['compose', '-p', p.project, ...p.files.flatMap((f) => ['-f', f]), 'down', '--remove-orphans'];
      try {
        await execFileAsync('docker', args, { cwd: p.cwd, timeout: 120_000, windowsHide: true });
      } catch {
        // The files moved, or the project can't be read: stop its containers by their label.
        try {
          const { stdout } = await execFileAsync('docker', ['ps', '-q', '--filter', `label=com.docker.compose.project=${p.project}`], { timeout: 30_000, windowsHide: true });
          const ids = stdout.split(/\s+/).filter(Boolean);
          if (ids.length) await execFileAsync('docker', ['stop', ...ids], { timeout: 120_000, windowsHide: true });
        } catch (err) {
          this.log.warn(`could not stop compose project ${p.project} (is Docker running?): ${(err as Error).message.split('\n')[0]}`);
        }
      }
    }
    if (projects.length) writeFileSync(this.composeFile, '[]');
  }

  private async reapProcesses() {
    if (!existsSync(this.file)) return;
    let entries: TrackedEntry[] = [];
    try {
      entries = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch {
      /* corrupt file: ignore */
    }
    if (entries.length === 0) return;

    const table = isWindows ? await windowsProcessTable().catch(() => []) : [];
    for (const entry of entries) {
      if (await isAlive(entry)) {
        this.log.warn(`killing leftover process ${entry.label} (pid ${entry.pid})`);
        await killTree(entry.pid);
      }
      for (const ref of entry.descendants ?? []) {
        const live = table.find((p) => p.pid === ref.pid && p.name === ref.name && p.created === ref.created);
        if (!live) continue;
        this.log.warn(`killing orphaned ${ref.name} of ${entry.label} (pid ${ref.pid})`);
        await killTree(ref.pid);
      }
    }
    writeFileSync(this.file, '[]');
  }

  /** Records the current descendants of every tracked process (Windows only). */
  private async snapshot() {
    if (!isWindows || this.tracked.size === 0) return;
    try {
      const table = await windowsProcessTable();
      for (const entry of this.tracked.values()) entry.descendants = descendantsOf(table, entry.pid);
      this.persist();
    } catch {
      /* best effort */
    }
  }

  private track(entry: TrackedEntry) {
    this.tracked.set(entry.pid, entry);
    this.persist();
    if (isWindows && !this.snapshotTimer) {
      this.snapshotTimer = setInterval(() => void this.snapshot(), SNAPSHOT_INTERVAL_MS);
      this.snapshotTimer.unref();
    }
  }

  private untrack(pid: number) {
    this.tracked.delete(pid);
    this.persist();
    if (this.tracked.size === 0 && this.snapshotTimer) {
      clearInterval(this.snapshotTimer);
      this.snapshotTimer = undefined;
    }
  }

  private persist() {
    try {
      writeFileSync(this.file, JSON.stringify([...this.tracked.values()], null, 2));
    } catch {
      /* best effort */
    }
  }
}

interface ProcessRow extends ProcessRef {
  ppid: number;
}

/** All processes with parent and creation time, via one PowerShell call. */
async function windowsProcessTable(): Promise<ProcessRow[]> {
  const script =
    'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId)|$($_.ParentProcessId)|$($_.Name)|$(if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc() } else { 0 })" }';
  const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [pid, ppid, name, created] = line.split('|');
      return { pid: Number(pid), ppid: Number(ppid), name: name ?? '', created: Number(created) };
    });
}

function descendantsOf(table: ProcessRow[], rootPid: number): ProcessRef[] {
  const root = table.find((p) => p.pid === rootPid);
  if (!root) return [];
  const out: ProcessRef[] = [];
  const queue = [root];
  while (queue.length) {
    const parent = queue.shift()!;
    // A child must be younger than its parent; this skips PIDs that were reused.
    for (const child of table) {
      if (child.ppid === parent.pid && child.created >= parent.created && child.pid !== parent.pid) {
        out.push({ pid: child.pid, name: child.name, created: child.created });
        queue.push(child);
      }
    }
  }
  return out;
}

/** Ends a process and everything it started. Returns why it failed, if it did (already gone counts as done). */
async function killTree(pid: number): Promise<string | undefined> {
  try {
    if (isWindows) {
      await execFileAsync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, timeout: 30_000 });
    } else {
      process.kill(-pid, 'SIGTERM');
      await delay(3000);
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
    return undefined;
  } catch (err) {
    const e = err as Error & { stderr?: string; stdout?: string; code?: string };
    if (e.code === 'ESRCH') return undefined;
    const text = `${e.stderr ?? ''}${e.stdout ?? ''}`.trim() || e.message;
    return /not found|no running instance/i.test(text) && !/could not be terminated/i.test(text) ? undefined : text.split(/\r?\n/).filter(Boolean).slice(-2).join(' ');
  }
}

async function isAlive(entry: TrackedEntry): Promise<boolean> {
  try {
    if (isWindows) {
      const { stdout } = await execFileAsync('tasklist', ['/FI', `PID eq ${entry.pid}`, '/FO', 'CSV', '/NH'], {
        windowsHide: true,
      });
      // Only kill if the image still matches, to avoid hitting a reused PID.
      return stdout.toLowerCase().includes(`"${entry.image.toLowerCase()}"`);
    }
    process.kill(entry.pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Best-effort description of who listens on a local TCP port, for error messages. */
export async function describePortOwner(port: number): Promise<string | undefined> {
  try {
    if (isWindows) {
      const script = `$c = Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction Stop | Select-Object -First 1; $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)"; "$($p.Name) (pid $($p.ProcessId)): $($p.CommandLine)"`;
      const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true,
        timeout: 10_000,
      });
      return stdout.trim() || undefined;
    }
    const { stdout } = await execFileAsync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN'], { timeout: 5000 });
    return stdout.split('\n')[1]?.trim() || undefined;
  } catch {
    return undefined;
  }
}

export const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
