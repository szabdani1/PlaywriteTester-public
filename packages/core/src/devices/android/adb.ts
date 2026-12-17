// adb for one device: shell commands, screenshots, installing apps, the
// proxy, display settings. Plain execFile: no shell, arguments as given.
import { execFile } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AndroidTools } from './tools.ts';

function adbRun(tools: AndroidTools, args: string[], timeoutMs = 60_000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(tools.adb, args, { env: { ...process.env, ...tools.env }, windowsHide: true, timeout: timeoutMs, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      // Tools on the device (am, pm) say what went wrong on stdout.
      const said = `${stderr.toString()}\n${stdout.toString()}`.split('\n').map((l) => l.trim()).filter((l) => /error|fail|exception|unable|not found/i.test(l));
      if (err) reject(new Error(`adb ${args.filter((a) => a !== '-s').slice(0, 4).join(' ')}: ${said[0] ?? err.message.trim().split('\n')[0]}`));
      else resolve(stdout);
    });
  });
}

/**
 * The adb server runs, and its key pair is complete: Google Play images only
 * talk to an adb whose public key they got at boot (~/.android/adbkey.pub).
 */
export async function ensureAdbKey(tools: AndroidTools): Promise<void> {
  await adbRun(tools, ['start-server']);
  const dir = path.join(process.env.ANDROID_USER_HOME ?? path.join(os.homedir(), '.android'));
  const key = path.join(dir, 'adbkey');
  if (existsSync(key) && !existsSync(`${key}.pub`)) writeFileSync(`${key}.pub`, await adbRun(tools, ['pubkey', key]));
}

/** Stops adb's background server. */
export async function adbKillServer(tools: AndroidTools): Promise<void> {
  await adbRun(tools, ['kill-server'], 10_000);
}

/** Serials adb sees, with their state ("device" when usable). */
export async function adbDevices(tools: AndroidTools): Promise<Map<string, string>> {
  const out = (await adbRun(tools, ['devices'])).toString();
  const map = new Map<string, string>();
  for (const line of out.split('\n').slice(1)) {
    const [serial, state] = line.trim().split(/\s+/);
    if (serial && state) map.set(serial, state);
  }
  return map;
}

export class Adb {
  constructor(
    private tools: AndroidTools,
    readonly serial: string,
  ) {}

  run(args: string[], timeoutMs?: number): Promise<Buffer> {
    return adbRun(this.tools, ['-s', this.serial, ...args], timeoutMs);
  }

  async shell(command: string, timeoutMs?: number): Promise<string> {
    return (await this.run(['shell', command], timeoutMs)).toString().replace(/\r\n/g, '\n').trim();
  }

  /** The screen as PNG. */
  screenshot(): Promise<Buffer> {
    return this.run(['exec-out', 'screencap', '-p'], 20_000);
  }

  /** UiAutomator's view of the screen (every window), without Appium. */
  async dump(): Promise<string> {
    await this.shell('uiautomator dump /data/local/tmp/pwt-ui.xml', 30_000);
    return (await this.run(['exec-out', 'cat', '/data/local/tmp/pwt-ui.xml'])).toString('utf8');
  }

  /** Android has checked the network (Wi-Fi validated), waiting up to `timeoutMs`. */
  async networkReady(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const line = await this.shell('dumpsys connectivity | grep -m1 NetworkAgentInfo').catch(() => '');
      if (/IS_VALIDATED/.test(line)) return true;
      if (Date.now() > deadline) return false;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  async booted(): Promise<boolean> {
    return (await this.shell('getprop sys.boot_completed').catch(() => '')) === '1';
  }

  /** Installs or updates an app; one signed with another key replaces the installed one (its data goes). */
  async install(apk: string, pkg: string): Promise<void> {
    try {
      await this.run(['install', '-r', '-t', apk], 180_000);
    } catch (err) {
      if (!/INSTALL_FAILED_UPDATE_INCOMPATIBLE/.test((err as Error).message)) throw err;
      await this.run(['uninstall', pkg]);
      await this.run(['install', '-t', apk], 180_000);
    }
  }

  async installed(pkg: string): Promise<boolean> {
    return (await this.shell(`pm path ${pkg}`).catch(() => '')).startsWith('package:');
  }

  /** The app's launcher activity, e.g. com.shop/.MainActivity. */
  async launcher(pkg: string): Promise<string> {
    const out = await this.shell(`cmd package resolve-activity --brief -c android.intent.category.LAUNCHER ${pkg}`);
    const line = out.split('\n').pop() ?? '';
    if (!line.includes('/')) throw new Error(`${pkg} has no launcher activity (is it installed?)`);
    return line.trim();
  }

  /** Starts an activity (or the app's launcher one), with string extras; waits until it's shown. */
  /** Right after a boot or an install the system can still be settling: a few tries. */
  async start(component: string, extras: Record<string, string> = {}): Promise<void> {
    const args = Object.entries(extras).flatMap(([k, v]) => ['--es', k, quote(v)]);
    for (let attempt = 1; ; attempt++) {
      try {
        const out = await this.shell(['am', 'start', '-W', '-S', '-n', component, ...args].join(' '), 60_000);
        if (/^Error/m.test(out)) throw new Error(out.split('\n').find((l) => l.startsWith('Error')) ?? out);
        return;
      } catch (err) {
        if (attempt >= 3) throw err;
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  }

  /** Opens a web address in Chrome, or a deep link in an app. */
  async open(url: string, pkg?: string): Promise<void> {
    await this.shell(['am', 'start', '-W', '-a', 'android.intent.action.VIEW', '-d', quote(url), ...(pkg ? ['-p', pkg] : [])].join(' '), 60_000);
  }

  /** The device's HTTP proxy (host:port as the device reaches it), or none. */
  async setProxy(hostPort: string | null): Promise<void> {
    await this.shell(`settings put global http_proxy ${hostPort ?? ':0'}`);
  }

  async clearData(pkg: string): Promise<void> {
    await this.shell(`pm clear ${pkg}`);
  }

  async key(code: number): Promise<void> {
    await this.shell(`input keyevent ${code}`);
  }

  async tap(x: number, y: number): Promise<void> {
    await this.shell(`input tap ${Math.round(x)} ${Math.round(y)}`);
  }

  /** The package has a running process. */
  async running(pkg: string): Promise<boolean> {
    return /\d/.test(await this.shell(`pidof ${pkg}`).catch(() => ''));
  }

  /** Types text into the focused field (spaces and symbols escaped for `input text`). */
  async text(text: string): Promise<void> {
    if (!text) return;
    await this.shell(`input text ${quote(text.replace(/ /g, '%s'))}`);
  }

  async swipe(x1: number, y1: number, x2: number, y2: number, ms = 300): Promise<void> {
    await this.shell(`input swipe ${[x1, y1, x2, y2, ms].map(Math.round).join(' ')}`);
  }
}

/** One argument for the device's shell (sh): single-quoted. */
function quote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}
