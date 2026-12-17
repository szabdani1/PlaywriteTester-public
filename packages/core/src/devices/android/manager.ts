// The Android tab: what's installed (the tools, Android versions), the
// workspace's Android devices and their emulators; installing the tools or a
// version and asking Windows for its hypervisor in the background (one at a
// time, with progress); removing a version; adding, changing and removing
// Android devices in devices.yaml; stopping an emulator.
import { ANDROID_PROFILES, type AndroidJob, type AndroidState, type AndroidVersionInfo, type DeviceConfig } from '@pwt/shared';
import { removeDevice, saveAndroidDevice, type AndroidDeviceInput } from '../../config/devices-file.ts';
import type { Workspace } from '../../config/workspace.ts';
import { BadRequestError, ConflictError, NotFoundError } from '../../errors.ts';
import type { EventBus } from '../../events.ts';
import type { LogHub, Logger } from '../../logs.ts';
import type { Emulators } from './emulator.ts';
import { accelCheck, enableHypervisor, imageCatalog, installTools, installVersion, removeVersion, type SetupProgress } from './setup.ts';
import { androidPaths, androidTools, installedImages } from './tools.ts';

/** The lines of a job's output kept for the tab. */
const MAX_LINES = 60;

interface Deps {
  emulators: Emulators;
  workspace: () => Workspace;
  /** Where devices.yaml is: the workspace's top (shared by every app). */
  devicesRoot: string;
  reloadWorkspace: () => Promise<void>;
  bus: EventBus;
  logs: LogHub;
}

export class AndroidManager {
  private job: AndroidJob | undefined;
  private log: Logger;

  constructor(private deps: Deps) {
    this.log = deps.logs.scoped('android');
  }

  async state(): Promise<AndroidState> {
    const tools = androidTools();
    const devices = [...this.deps.workspace().devices.values()].filter((d) => d.android);
    const installed = installedImages(androidPaths().sdk);
    const { images, online } = await imageCatalog();
    const versions = new Map<number, AndroidVersionInfo>();
    for (const image of images) versions.set(image.version, { version: image.version, api: image.api, installed: false, bytes: image.bytes, devices: [] });
    for (const image of installed) versions.set(image.version, { ...(versions.get(image.version) ?? { bytes: undefined }), version: image.version, api: image.api, installed: true, devices: [] });
    for (const d of devices) {
      const v = versions.get(d.android!.version) ?? { version: d.android!.version, api: d.android!.api, installed: false, devices: [] };
      v.devices.push(d.id);
      versions.set(v.version, v);
    }
    const emulators = new Map(this.deps.emulators.list().map((e) => [e.deviceId, e]));
    const acceleration = await accelCheck();
    return {
      home: androidPaths().home,
      ready: !('missing' in tools),
      ...('missing' in tools ? { missing: tools.missing } : {}),
      ...(acceleration ? { acceleration } : {}),
      versions: [...versions.values()].sort((a, b) => b.version - a.version),
      online,
      devices: devices.map((d) => {
        const emulator = emulators.get(d.id);
        return {
          id: d.id,
          name: d.name,
          android: d.android!,
          installed: installed.some((i) => i.api === d.android!.api),
          ...(emulator ? { emulator: { ...emulator, ...(this.deps.emulators.inRun(d) ? { inRun: true } : {}) } } : {}),
        };
      }),
      ...(this.job ? { job: this.job } : {}),
    };
  }

  // ── installing (in the background) ─────────────────────────────────────

  installTools(): AndroidJob {
    return this.start('tools', 'Installing the Android tools', (p) => installTools(p));
  }

  async addVersion(version: number): Promise<AndroidJob> {
    if (installedImages().some((i) => i.version === version)) throw new ConflictError(`Android ${version} is installed already`);
    const { images, online } = await imageCatalog();
    const image = images.find((i) => i.version === version);
    if (!image) throw new NotFoundError(online ? `Google offers no emulator image with Google Play for Android ${version}` : 'Google’s list of Android versions can’t be read (offline?)');
    return this.start('version', `Installing Android ${version}`, (p) => installVersion(image, p));
  }

  hypervisor(): AndroidJob {
    return this.start('hypervisor', 'Turning on Windows Hypervisor Platform', async (p) => {
      await enableHypervisor(p);
      await accelCheck(true);
    });
  }

  private start(kind: AndroidJob['kind'], title: string, work: (p: SetupProgress) => Promise<void>): AndroidJob {
    if (this.job?.status === 'running') throw new ConflictError(`${this.job.title} is still running`);
    const job: AndroidJob = { id: `a${Date.now().toString(36)}`, kind, title, status: 'running', lines: [], startedAt: Date.now() };
    this.job = job;
    this.log.info(title);
    let timer: NodeJS.Timeout | undefined;
    const emit = (now = false) => {
      // Progress comes fast: a few updates a second are enough.
      if (now) {
        clearTimeout(timer);
        timer = undefined;
        this.deps.bus.emit({ type: 'android.job', job });
      } else timer ??= setTimeout(() => emit(true), 250);
    };
    const line = (text: string) => {
      job.lines.push(text);
      if (job.lines.length > MAX_LINES) job.lines.splice(0, job.lines.length - MAX_LINES);
    };
    const progress: SetupProgress = {
      step: (text) => {
        job.step = text;
        delete job.percent;
        line(text);
        this.log.info(text);
        emit(true);
      },
      percent: (value) => {
        job.percent = value;
        emit();
      },
      line: (text) => {
        line(text);
        emit();
      },
    };
    emit(true);
    void work(progress)
      .then(
        () => {
          job.status = 'done';
          this.log.info(`${title}: done`);
        },
        (err: Error) => {
          job.status = 'failed';
          job.error = err.message.split('\n')[0];
          this.log.warn(`${title}: ${job.error}`);
        },
      )
      .finally(() => {
        job.endedAt = Date.now();
        delete job.percent;
        emit(true);
      });
    return job;
  }

  removeVersion(version: number) {
    const users = [...this.deps.workspace().devices.values()].filter((d) => d.android?.version === version).map((d) => d.name);
    if (users.length) throw new ConflictError(`Android ${version} is used by ${users.join(', ')}: change ${users.length === 1 ? 'its' : 'their'} version or remove ${users.length === 1 ? 'it' : 'them'} first`);
    if (this.job?.status === 'running') throw new ConflictError(`${this.job.title} is still running`);
    removeVersion(version);
    this.log.info(`Android ${version} removed`);
  }

  // ── Android devices in devices.yaml ────────────────────────────────────

  /** Adds a device (no id) or changes one; a running emulator gets the new settings on its next run (a new profile or version: once it's stopped). */
  async saveDevice(input: AndroidDeviceInput, id?: string): Promise<DeviceConfig> {
    if (!ANDROID_PROFILES[input.profile]) throw new BadRequestError(`unknown hardware profile "${input.profile}" (${Object.keys(ANDROID_PROFILES).join(', ')})`);
    if (id) {
      const before = this.deps.workspace().devices.get(id)?.android;
      if (before && this.deps.emulators.isRunning(before.avd) && (before.profile !== input.profile || before.version !== input.version)) {
        throw new ConflictError(`${input.name}'s emulator is running: stop it first to change its phone or Android version`);
      }
    }
    const device = saveAndroidDevice(this.deps.devicesRoot, input, id);
    await this.deps.reloadWorkspace();
    return device;
  }

  async removeDevice(id: string) {
    const device = this.deps.workspace().devices.get(id);
    if (!device?.android) throw new NotFoundError(`no Android device "${id}"`);
    if (this.deps.emulators.isRunning(device.android.avd)) throw new ConflictError(`${device.name}'s emulator is running: stop it first`);
    removeDevice(this.deps.devicesRoot, id);
    await this.deps.reloadWorkspace();
  }

  /** Stops a device's emulator (not while a run uses it). */
  async stopEmulator(id: string) {
    const device = this.deps.workspace().devices.get(id);
    if (!device?.android) throw new NotFoundError(`no Android device "${id}"`);
    if (this.deps.emulators.inRun(device)) throw new ConflictError(`a run is using ${device.name}`);
    await this.deps.emulators.stopDevice(device);
  }

  /** Starts a device's emulator now (it's ready when a run or the live screen needs it). */
  async startEmulator(id: string) {
    const device = this.deps.workspace().devices.get(id);
    if (!device?.android) throw new NotFoundError(`no Android device "${id}"`);
    void this.deps.emulators.ready(device).catch((err: Error) => this.log.warn(`${device.name}: ${err.message}`));
  }
}
