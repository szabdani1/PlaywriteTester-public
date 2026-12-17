// Installing what Android emulators need, for the Android tab: the tools (a
// JDK when there's none, the SDK command-line tools, adb, the emulator) and
// Android versions (emulator images with Google Play) into the user's folder,
// no admin rights; Windows' hypervisor feature (an admin prompt). Installing
// SDK packages accepts Google's Android SDK license terms
// (https://developer.android.com/studio/terms); the Android CLI's usage
// metrics are off.
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parseImageCatalog, type AndroidImage } from '@pwt/shared';
import { ABI, androidPaths, bat, exe, findJdk, forgetTools, installedImages, javaVersion } from './tools.ts';

const isWindows = process.platform === 'win32';
const BASE_PACKAGES = ['platform-tools', 'emulator'];
const CATALOG = 'https://dl.google.com/android/repository/sys-img/google_apis_playstore/sys-img2-3.xml';

export interface SetupProgress {
  /** A new step ("Downloading Android 13"). */
  step: (text: string) => void;
  /** How far the step is, 0–100. */
  percent: (value: number) => void;
  /** A line of the tools' output. */
  line: (text: string) => void;
}

// ── the tools ────────────────────────────────────────────────────────────

/** Installs or completes the tools; what's there is kept. */
export async function installTools(p: SetupProgress): Promise<void> {
  const paths = androidPaths();
  mkdirSync(paths.home, { recursive: true });
  const java = await jdk(p);
  const env = sdkEnv(java);
  await cmdlineTools(p);
  await sdkInstall(BASE_PACKAGES, env, p);
  forgetTools();
}

/** Installs an Android version (the tools first, when they're missing). */
export async function installVersion(image: AndroidImage, p: SetupProgress): Promise<void> {
  const paths = androidPaths();
  if (!existsSync(paths.emulator) || !existsSync(paths.cmdlineTools)) await installTools(p);
  const java = findJdk(paths.jdk);
  if (!java) throw new Error('no JDK 17 or later: install the tools first');
  p.step(`Downloading and installing Android ${image.version} (about ${Math.round(image.bytes / 1e9 * 10) / 10} GB)`);
  await sdkInstall([image.package], sdkEnv(java), p);
}

/** Removes an Android version's emulator image. */
export function removeVersion(version: number): void {
  const image = installedImages().find((i) => i.version === version);
  if (!image) throw new Error(`Android ${version} isn't installed`);
  rmSync(image.dir, { recursive: true, force: true });
  // Its parents when nothing else is in them (system-images/android-35/google_apis_playstore).
  const root = path.join(androidPaths().sdk, 'system-images');
  let dir = path.dirname(image.dir);
  while (dir.startsWith(root + path.sep) && readdirSync(dir).length === 0) {
    rmSync(dir, { recursive: true, force: true });
    dir = path.dirname(dir);
  }
}

function sdkEnv(java: string): NodeJS.ProcessEnv {
  const { sdk, avdHome } = androidPaths();
  return { ...process.env, JAVA_HOME: java, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk, ANDROID_AVD_HOME: avdHome };
}

/** JAVA_HOME when it's 17 or later; otherwise a Temurin 17 in the tools folder. */
async function jdk(p: SetupProgress): Promise<string> {
  const { home, jdk: own } = androidPaths();
  const found = findJdk(own);
  if (found) {
    p.line(`JDK ${javaVersion(found)}: ${found}`);
    return found;
  }
  p.step('Downloading a JDK (Temurin 17)');
  const zip = path.join(home, 'jdk.zip');
  await download(`https://api.adoptium.net/v3/binary/latest/17/ga/${isWindows ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux'}/${process.arch === 'arm64' ? 'aarch64' : 'x64'}/jdk/hotspot/normal/eclipse`, zip, p);
  const tmp = path.join(home, 'jdk.tmp');
  await extract(zip, tmp);
  // The archive holds one folder (jdk-17…).
  rmSync(own, { recursive: true, force: true });
  renameSync(path.join(tmp, readdirSync(tmp)[0]!), own);
  rmSync(tmp, { recursive: true, force: true });
  rmSync(zip, { force: true });
  return own;
}

/** The newest SDK command-line tools for this system, from Google's package list. */
async function cmdlineTools(p: SetupProgress): Promise<void> {
  const { home, cmdlineTools: target } = androidPaths();
  if (existsSync(path.join(target, 'bin', bat('sdkmanager')))) return p.line('SDK command-line tools: there');
  p.step('Downloading the Android SDK command-line tools');
  const list = await (await fetch('https://dl.google.com/android/repository/repository2-3.xml')).text();
  const os_ = isWindows ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux';
  const builds = [...list.matchAll(new RegExp(`commandlinetools-${os_}-(\\d+)_latest\\.zip`, 'g'))].map((m) => Number(m[1]));
  if (!builds.length) throw new Error('could not find the SDK command-line tools in Google’s package list');
  const build = Math.max(...builds);
  const zip = path.join(home, 'cmdline-tools.zip');
  await download(`https://dl.google.com/android/repository/commandlinetools-${os_}-${build}_latest.zip`, zip, p);
  const tmp = path.join(home, 'cmdline-tools.tmp');
  await extract(zip, tmp);
  mkdirSync(path.dirname(target), { recursive: true });
  rmSync(target, { recursive: true, force: true });
  renameSync(path.join(tmp, 'cmdline-tools'), target);
  rmSync(tmp, { recursive: true, force: true });
  rmSync(zip, { force: true });
  p.line(`SDK command-line tools ${build}: installed`);
}

/** Installs SDK packages that aren't there (the Android CLI when the tools have it, else sdkmanager). */
async function sdkInstall(packages: string[], env: NodeJS.ProcessEnv, p: SetupProgress): Promise<void> {
  const { sdk, cmdlineTools: tools } = androidPaths();
  const there = (pkg: string) => existsSync(path.join(sdk, ...pkg.split(';'), 'source.properties')) || existsSync(path.join(sdk, ...pkg.split(';'), 'package.xml'));
  const missing = packages.filter((pkg) => !there(pkg));
  if (!missing.length) return p.line(`there: ${packages.join(', ')}`);
  p.step(`Installing ${missing.map(describePackage).join(', ')}`);
  p.line('The Android SDK license terms apply: https://developer.android.com/studio/terms');
  const cli = path.join(tools, 'bin', exe('android'));
  if (existsSync(cli)) {
    await run(cli, ['--no-metrics', `--sdk=${sdk}`, 'sdk', 'install', ...missing.map((pkg) => pkg.replaceAll(';', '/'))], { env }, p);
  } else {
    const sdkmanager = path.join(tools, 'bin', bat('sdkmanager'));
    await run(sdkmanager, ['--licenses', `--sdk_root=${sdk}`], { env, input: 'y\n'.repeat(30) }, p);
    await run(sdkmanager, [`--sdk_root=${sdk}`, ...missing], { env }, p);
  }
  const still = missing.filter((pkg) => !there(pkg));
  if (still.length) throw new Error(`not installed: ${still.join(', ')}`);
}

function describePackage(pkg: string): string {
  const image = /^system-images;android-(\d+)/.exec(pkg);
  if (image) return `the Android image (API ${image[1]})`;
  return pkg.split(';')[0]!.replace('platform-tools', 'adb');
}

// ── Android versions offered ─────────────────────────────────────────────

let catalog: { at: number; images: AndroidImage[]; online: boolean } | undefined;

/** The Android versions Google offers for this processor (from its catalog: cached, and kept for offline use). */
export async function imageCatalog(): Promise<{ images: AndroidImage[]; online: boolean }> {
  if (catalog && Date.now() - catalog.at < 6 * 3600_000) return catalog;
  const file = path.join(androidPaths().home, 'google-play-images.xml');
  try {
    const res = await fetch(CATALOG, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(String(res.status));
    const xml = await res.text();
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, xml);
    catalog = { at: Date.now(), images: parseImageCatalog(xml, ABI), online: true };
  } catch {
    const images = existsSync(file) ? parseImageCatalog(readFileSync(file, 'utf8'), ABI) : [];
    // Offline: tried again in a minute.
    catalog = { at: Date.now() - 6 * 3600_000 + 60_000, images, online: false };
  }
  return catalog;
}

// ── the emulator's speed ─────────────────────────────────────────────────

let acceleration: { at: number; value: { ok: boolean; text: string } } | undefined;

/** Whether the emulator gets hardware acceleration (asked once in a while). */
export async function accelCheck(fresh = false): Promise<{ ok: boolean; text: string } | undefined> {
  const { emulator } = androidPaths();
  if (!existsSync(emulator)) return undefined;
  if (!fresh && acceleration && Date.now() - acceleration.at < 10 * 60_000) return acceleration.value;
  const out = await new Promise<{ code: number | null; text: string }>((resolve) => {
    const child = spawn(emulator, ['-accel-check'], { windowsHide: true });
    let text = '';
    child.stdout.on('data', (d) => (text += d));
    child.stderr.on('data', (d) => (text += d));
    child.on('error', () => resolve({ code: 1, text: 'the emulator could not be started' }));
    child.on('exit', (code) => resolve({ code, text }));
  });
  // Its own markers ("accel:", "accel", an exit code) around the sentence that says it.
  const text = out.text.trim().split(/\r?\n/).filter((l) => !/^accel:?$|^accel:|^\d+$/.test(l.trim())).join(' ').trim();
  acceleration = { at: Date.now(), value: { ok: out.code === 0, text } };
  return acceleration.value;
}

/** With Hyper-V on, the emulator needs Windows' "Windows Hypervisor Platform": asks Windows for it (an admin prompt; a restart afterwards). */
export async function enableHypervisor(p: SetupProgress): Promise<void> {
  if (!isWindows) throw new Error('only needed on Windows');
  p.step('Asking Windows to turn on "Windows Hypervisor Platform": accept the admin prompt');
  const command = 'Enable-WindowsOptionalFeature -Online -FeatureName HypervisorPlatform -All -NoRestart | Out-Null';
  await run('powershell.exe', ['-NoProfile', '-Command', `Start-Process powershell -Verb RunAs -Wait -ArgumentList '-NoProfile','-Command','${command}'`], {}, p).catch(() => {
    throw new Error('Windows did not turn it on (was the prompt declined?)');
  });
  p.line('Done: restart Windows, then the emulator runs at full speed.');
}

// ── helpers ──────────────────────────────────────────────────────────────

/** Runs a tool, its output as lines (and a percent when it prints one). .bat and .cmd go through the shell, every argument quoted. */
function run(file: string, args: string[], opts: { env?: NodeJS.ProcessEnv; input?: string }, p: SetupProgress): Promise<void> {
  return new Promise((resolve, reject) => {
    const shell = isWindows && /\.(bat|cmd)$/i.test(file);
    const child = shell
      ? spawn([file, ...args].map((a) => `"${a}"`).join(' '), { shell: true, env: opts.env ?? process.env, windowsHide: true })
      : spawn(file, args, { env: opts.env ?? process.env, windowsHide: true });
    let last = '';
    const onData = (chunk: Buffer) => {
      for (const raw of chunk.toString().split(/[\r\n]+/)) {
        const line = raw.trim();
        if (!line) continue;
        const pct = [...line.matchAll(/(\d{1,3})(?:\.\d+)?\s?%/g)].at(-1);
        if (pct) p.percent(Math.min(100, Number(pct[1])));
        // Progress bars repeat: keep a line only when it says something new.
        const text = line.replace(/\[[=> .-]*\]\s*/g, '').replace(/\d{1,3}(\.\d+)?\s?%/g, '').trim();
        if (text && text !== last) p.line(text);
        last = text;
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    if (opts.input !== undefined) child.stdin?.end(opts.input);
    else child.stdin?.end();
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${path.basename(file)} ${args.find((a) => !a.startsWith('-')) ?? ''} failed (exit code ${code})`))));
  });
}

async function download(url: string, file: string, p: SetupProgress): Promise<void> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`download failed: ${url} (${res.status})`);
  const total = Number(res.headers.get('content-length') ?? 0);
  let done = 0;
  const count = new Transform({
    transform(chunk: Buffer, _enc, next) {
      done += chunk.length;
      if (total) p.percent(Math.round((done / total) * 100));
      next(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), count, createWriteStream(file));
  p.line(`downloaded ${path.basename(file)} (${Math.round(statSync(file).size / 1048576)} MB)`);
}

/** Unzips with the system's tar (Windows 10 and later have it; not Git's, which reads "C:" as a host). */
async function extract(zip: string, dir: string): Promise<void> {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const tar = isWindows ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  await run(tar, ['-xf', zip, '-C', dir], {}, { step: () => {}, percent: () => {}, line: () => {} });
}
