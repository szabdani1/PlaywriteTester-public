// Android emulators (docs/plans/android-emulators.md): made when missing
// (avdmanager), started when a run or the live view needs one, kept while the
// app runs, stopped with it (they're in the process registry: stopped by their
// own process, never by name). Every start is a cold boot (about half a
// minute; the Play images' snapshots come back with adb offline here), then
// animations off, Chrome without its first-run screens, and the device's
// settings (font size, dark mode, landscape). Nothing of a session is kept for
// the next: the data partition is wiped at each start.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import type { EmulatorInfo, ResolvedDevice } from '@pwt/shared';
import { ConflictError } from '../../errors.ts';
import type { ManagedProcess, ProcessRegistry } from '../../env/proc.ts';
import type { EventBus } from '../../events.ts';
import type { LogHub, Logger } from '../../logs.ts';
import { Adb, adbDevices, adbKillServer, ensureAdbKey } from './adb.ts';
import { androidTools, installedImages, type AndroidTools, type InstalledImage } from './tools.ts';

const BOOT_TIMEOUT = 240_000;

interface Running {
  serial: string;
  /** Absent: it was already running (started elsewhere), so it isn't ours to stop. */
  proc?: ManagedProcess;
  adb: Adb;
}

export class Emulators {
  private running = new Map<string, Running>();
  private starting = new Map<string, Promise<Adb>>();
  /** Emulators a run is using now (its Appium session must be the only one). */
  private runs = new Set<string>();
  /** This app started adb's server (or used it): stopped with the app when nothing else uses it. */
  private usedAdb = false;
  /** Who to tell when a run takes an emulator. */
  private runListeners = new Map<string, Set<() => void>>();
  /** What each emulator is doing, for the UI. */
  private states = new Map<string, EmulatorInfo>();
  private log: Logger;

  constructor(private deps: { procs: ProcessRegistry; logs: LogHub; bus?: EventBus }) {
    this.log = deps.logs.scoped('android');
  }

  /** The emulators the app uses, and what each is doing. */
  list(): EmulatorInfo[] {
    return [...this.states.values()];
  }

  private state(device: ResolvedDevice, state: EmulatorInfo['state'] | null, extra: Partial<EmulatorInfo> = {}) {
    const avd = device.android!.avd;
    if (state) this.states.set(avd, { deviceId: device.id, name: device.name, state, since: Date.now(), ...extra });
    else this.states.delete(avd);
    this.deps.bus?.emit({ type: 'emulators', emulators: this.list() });
  }

  /** The tools, or a message saying what to install. */
  tools(): AndroidTools {
    const tools = androidTools();
    if ('missing' in tools) throw new ConflictError(`Android: ${tools.missing}`);
    return tools;
  }

  /** The device's emulator, booted (made and started when needed). */
  async ready(device: ResolvedDevice): Promise<Adb> {
    if (!device.android) throw new ConflictError(`${device.name} isn't an Android device`);
    const avd = device.android.avd;
    const running = this.running.get(avd);
    if (running && (await adbDevices(this.tools()).catch(() => new Map<string, string>())).get(running.serial) === 'device') {
      // Its settings may have changed in devices.yaml since it started.
      await applySettings(running.adb, device);
      return running.adb;
    }
    let job = this.starting.get(avd);
    if (!job) {
      job = this.start(device).finally(() => this.starting.delete(avd));
      this.starting.set(avd, job);
    }
    return job;
  }

  /** Its emulator is up (no boot needed). */
  isUp(device: ResolvedDevice): boolean {
    return !!device.android && this.running.has(device.android.avd);
  }

  /** A run uses the device's emulator from now until `free`. */
  claim(device: ResolvedDevice) {
    if (!device.android) return;
    this.runs.add(device.android.avd);
    // What else used it (a live screen) goes: the run starts Chrome afresh.
    for (const fn of this.runListeners.get(device.android.avd) ?? []) fn();
    this.runListeners.delete(device.android.avd);
  }

  /** Called once when a run takes the device's emulator (a live screen on it closes). */
  onRun(device: ResolvedDevice, fn: () => void) {
    if (!device.android) return;
    const set = this.runListeners.get(device.android.avd) ?? new Set();
    set.add(fn);
    this.runListeners.set(device.android.avd, set);
  }

  free(device: ResolvedDevice) {
    if (device.android) this.runs.delete(device.android.avd);
  }

  /** A run is using the device's emulator. */
  inRun(device: ResolvedDevice): boolean {
    return !!device.android && this.runs.has(device.android.avd);
  }

  /**
   * Stops the emulators it started; then adb's own server too (it outlives
   * whoever started it), unless something else still uses it (a phone, an
   * emulator of Android Studio or of another PlaywriteTester, including one
   * this app only used).
   */
  async stopAll(): Promise<void> {
    const ours = new Set([...this.running.values()].filter((r) => r.proc).map((r) => r.serial));
    await Promise.all([...this.running.keys()].map((avd) => this.stop(avd)));
    if (!this.usedAdb) return;
    const tools = androidTools();
    if ('missing' in tools) return;
    // Its own emulators can still be listed a moment after they stopped.
    const others = [...(await adbDevices(tools).catch(() => new Map<string, string>())).keys()].filter((s) => !ours.has(s));
    if (others.length === 0) await adbKillServer(tools).catch(() => {});
  }

  /** Stops a device's emulator (one this app started). */
  async stopDevice(device: ResolvedDevice) {
    if (device.android) await this.stop(device.android.avd);
  }

  private async stop(avd: string) {
    const r = this.running.get(avd);
    if (!r) return;
    this.running.delete(avd);
    const info = this.states.get(avd);
    const forget = () => {
      this.states.delete(avd);
      this.deps.bus?.emit({ type: 'emulators', emulators: this.list() });
    };
    if (!r.proc) return forget();
    if (info) {
      this.states.set(avd, { ...info, state: 'stopping', since: Date.now() });
      this.deps.bus?.emit({ type: 'emulators', emulators: this.list() });
    }
    await r.adb.run(['emu', 'kill'], 10_000).catch(() => {});
    await Promise.race([r.proc.exited, new Promise((res) => setTimeout(res, 10_000))]);
    await r.proc.kill();
    forget();
    this.log.info(`emulator ${avd} stopped`);
  }

  private async start(device: ResolvedDevice): Promise<Adb> {
    const tools = this.tools();
    const { avd, profile } = device.android!;
    await ensureAdbKey(tools);
    this.usedAdb = true;
    // Already running (Android Studio, or an earlier app): used as it is, and left running.
    for (const [serial, state] of await adbDevices(tools)) {
      if (state !== 'device' || !serial.startsWith('emulator-')) continue;
      const other = new Adb(tools, serial);
      const name = (await other.run(['emu', 'avd', 'name'], 5000).catch(() => Buffer.from(''))).toString().split(/\r?\n/)[0]?.trim();
      if (name === avd && (await other.booted())) {
        this.log.info(`emulator ${avd} is already running (${serial}): using it`);
        // As this device has it: Chrome without its first-run screens, its settings (it may be turned, its text bigger).
        await this.prepare(other, device);
        this.running.set(avd, { serial, adb: other });
        this.state(device, 'ready', { serial, adopted: true });
        return other;
      }
    }
    // Its Android version: installed beforehand (the Android page), never downloaded in a run.
    const { version, api } = device.android!;
    const image = installedImages(tools.sdk).find((i) => i.api === api);
    if (!image) throw new ConflictError(`${device.name} runs Android ${version}, which isn't installed: add it on the Android page (or npm run android:setup -- --version ${version})`);
    const madeFor = emulatorImage(tools, avd);
    if (madeFor && madeFor !== image.package) {
      this.log.info(`remaking the emulator ${avd}: it was made for another Android version`);
      this.remove(tools, avd);
    }
    if (!existsSync(path.join(tools.avdHome, `${avd}.ini`))) {
      this.state(device, 'making');
      await this.create(tools, avd, profile, image).catch((err: Error) => {
        this.state(device, null);
        throw err;
      });
    }
    const port = await freeEmulatorPort(tools);
    const serial = `emulator-${port}`;
    const args = [
      '-avd', avd, '-port', String(port), '-no-audio', '-no-boot-anim', '-gpu', 'swiftshader_indirect',
      '-no-snapshot', '-wipe-data',
      // Nothing about this PC goes to Google: no usage statistics, no crash reports.
      '-no-metrics', '-crash-report-mode', 'disabled',
      // Without Vulkan: older Android versions' Chrome crashes drawing with it on the software GPU.
      '-feature', '-Vulkan',
      ...(process.env.PWT_HEADED === '1' ? [] : ['-no-window']),
    ];
    this.log.info(`starting the emulator ${avd}`);
    this.state(device, 'booting', { serial });
    const proc = this.deps.procs.spawn(tools.emulator, args, { cwd: tools.home, env: tools.env, source: `emulator:${device.id}`, stderrLevel: 'info' });
    const adb = new Adb(tools, serial);
    const started = Date.now();
    let exited: number | null | undefined;
    void proc.exited.then((code) => (exited = code));
    while (!(await adb.booted())) {
      if (exited !== undefined) {
        this.state(device, null);
        throw new Error(`the emulator ${avd} stopped while starting (exit code ${exited}); see the log`);
      }
      if (Date.now() - started > BOOT_TIMEOUT) {
        await proc.kill();
        this.state(device, null);
        throw new Error(`the emulator ${avd} didn't finish starting in ${BOOT_TIMEOUT / 1000} s`);
      }
      await sleep(1000);
    }
    this.running.set(avd, { serial, proc, adb });
    void proc.exited.then(() => {
      if (this.running.get(avd)?.proc !== proc) return;
      this.running.delete(avd);
      this.state(device, null);
    });
    this.state(device, 'preparing', { serial });
    await this.prepare(adb, device);
    // Apps can use the network once Android has checked it (right after a cold boot it may not have yet).
    if (!(await adb.networkReady(60_000))) this.log.warn(`emulator ${avd}: its network isn't validated after a minute; the app may not reach the backend`);
    this.state(device, 'ready', { serial });
    this.log.info(`emulator ${avd} ready (${serial}, ${Math.round((Date.now() - started) / 1000)} s)`);
    return adb;
  }

  /** Makes an emulator for a hardware profile; the on-screen keyboard shows (no hardware keyboard), as on a phone. */
  private async create(tools: AndroidTools, avd: string, profile: string, image: InstalledImage) {
    this.log.info(`making the emulator ${avd} (${profile}, Android ${image.version})`);
    // avdmanager ignores a folder that doesn't exist yet (and uses ~/.android/avd instead).
    mkdirSync(tools.avdHome, { recursive: true });
    const line = [tools.avdmanager, 'create', 'avd', '-n', avd, '-k', image.package, '-d', profile, '--force'].map((a) => `"${a}"`).join(' ');
    await new Promise<void>((resolve, reject) => {
      const child = spawn(line, { shell: true, env: { ...process.env, ...tools.env }, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
      let err = '';
      child.stderr.on('data', (d) => (err += d));
      // "Do you wish to create a custom hardware profile?"
      child.stdin.end('no\n');
      child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`avdmanager couldn't make ${avd}: ${err.trim().split('\n').pop()}`))));
    });
    const config = path.join(tools.avdHome, `${avd}.avd`, 'config.ini');
    const settings = { 'hw.keyboard': 'no', 'hw.ramSize': '3072', showDeviceFrame: 'no' };
    const kept = readFileSync(config, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l && !Object.keys(settings).some((k) => l.startsWith(`${k}=`)));
    writeFileSync(config, [...kept, ...Object.entries(settings).map(([k, v]) => `${k}=${v}`)].join('\n') + '\n');
  }

  /** Deletes an emulator (the next run makes it again); not while it runs, here or anywhere else. */
  async deleteEmulator(avd: string) {
    if (this.running.has(avd) || this.starting.has(avd) || (await this.runningAvds()).has(avd)) {
      throw new ConflictError(`the emulator ${avd} is running (here, in another PlaywriteTester or in Android Studio): stop it first`);
    }
    const tools = this.tools();
    if (!existsSync(path.join(tools.avdHome, `${avd}.ini`))) throw new ConflictError(`no emulator ${avd}`);
    this.remove(tools, avd);
    this.log.info(`emulator ${avd} deleted`);
  }

  /** It's running or starting here. */
  isRunning(avd: string): boolean {
    return this.running.has(avd) || this.starting.has(avd);
  }

  /** The emulators running on this computer (whoever started them), by name. */
  async runningAvds(): Promise<Set<string>> {
    const tools = androidTools();
    if ('missing' in tools) return new Set();
    const names = new Set<string>();
    for (const [serial, state] of await adbDevices(tools).catch(() => new Map<string, string>())) {
      if (state !== 'device' || !serial.startsWith('emulator-')) continue;
      const name = (await new Adb(tools, serial).run(['emu', 'avd', 'name'], 5000).catch(() => Buffer.from(''))).toString().split(/\r?\n/)[0]?.trim();
      if (name) names.add(name);
    }
    return names;
  }

  private remove(tools: AndroidTools, avd: string) {
    rmSync(path.join(tools.avdHome, `${avd}.avd`), { recursive: true, force: true });
    rmSync(path.join(tools.avdHome, `${avd}.ini`), { force: true });
  }

  /** After booting: no animations (steady screens), awake, Chrome without its first-run screens, the device's settings. */
  private async prepare(adb: Adb, device: ResolvedDevice) {
    for (const key of ['window_animation_scale', 'transition_animation_scale', 'animator_duration_scale']) await adb.shell(`settings put global ${key} 0`);
    await adb.shell('svc power stayon true').catch(() => {});
    // Chrome reads these flags when it's the debug app: no welcome, no "make Chrome your default".
    await adb.shell('echo "_ --disable-fre --no-default-browser-check --no-first-run" > /data/local/tmp/chrome-command-line');
    await adb.shell('am set-debug-app --persistent com.android.chrome');
    await applySettings(adb, device);
  }
}

/** The device's settings: Android's font size, dark mode, landscape. */
async function applySettings(adb: Adb, device: ResolvedDevice) {
  const a = device.android!;
  await adb.shell(`settings put system font_scale ${a.fontScale}`);
  await adb.shell(`cmd uimode night ${a.dark ? 'yes' : 'no'}`);
  await turnScreen(adb, a.landscape);
}

/**
 * Upright or turned, held there (both of Android's ways), until the display
 * really is. Playwright's Android connection can hold the screen's turn as it
 * was: whoever connects it turns the screen again afterwards.
 */
export async function turnScreen(adb: Adb, landscape: boolean) {
  const rotation = landscape ? 1 : 0;
  await adb.shell('settings put system accelerometer_rotation 0');
  await adb.shell(`settings put system user_rotation ${rotation}`);
  await adb.shell(`wm user-rotation lock ${rotation}`).catch(() => '');
  for (let i = 0; i < 20; i++) {
    const cur = /cur=(\d+)x(\d+)/.exec(await adb.shell('dumpsys window displays').catch(() => ''));
    if (cur && Number(cur[1]) > Number(cur[2]) === landscape) return;
    await sleep(250);
  }
}

/** The image an emulator was made with (avdmanager's -k), from its config.ini. */
function emulatorImage(tools: Pick<AndroidTools, 'avdHome'>, avd: string): string | undefined {
  const config = path.join(tools.avdHome, `${avd}.avd`, 'config.ini');
  if (!existsSync(config)) return undefined;
  const dir = /^image\.sysdir\.1\s*=\s*(.+)$/m.exec(readFileSync(config, 'utf8'))?.[1]?.trim();
  return dir?.replace(/[\\/]+$/, '').split(/[\\/]+/).join(';');
}

/** An even port from 5600 that no emulator uses and nothing listens on (its console and adb use port and port+1). */
async function freeEmulatorPort(tools: AndroidTools): Promise<number> {
  const used = new Set([...(await adbDevices(tools)).keys()].map((s) => Number(/^emulator-(\d+)$/.exec(s)?.[1] ?? 0)));
  for (let port = 5600; port < 5700; port += 2) {
    if (used.has(port)) continue;
    if ((await portFree(port)) && (await portFree(port + 1))) return port;
  }
  throw new Error('no free port for an emulator (5600–5700)');
}

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
