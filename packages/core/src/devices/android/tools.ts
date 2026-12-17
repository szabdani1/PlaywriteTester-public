// Where the Android tools live (the Android tab installs them there, setup.ts):
// PWT_ANDROID_HOME, or the user's folder. What's installed: the tools (adb, the
// emulator, avdmanager and the JDK it needs), and the Android versions
// (emulator images with Google Play: Chrome included).
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { androidVersion } from '@pwt/shared';

const isWindows = process.platform === 'win32';
export const exe = (name: string) => (isWindows ? `${name}.exe` : name);
export const bat = (name: string) => (isWindows ? `${name}.bat` : name);

/** The emulator images for this computer's processor. */
export const ABI = process.arch === 'arm64' ? 'arm64-v8a' : 'x86_64';

/** Where each tool is (whether or not it's installed yet). */
export function androidPaths() {
  const home = process.env.PWT_ANDROID_HOME
    ? path.resolve(process.env.PWT_ANDROID_HOME)
    : isWindows
      ? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'PlaywriteTester', 'android')
      : path.join(os.homedir(), '.local', 'share', 'PlaywriteTester', 'android');
  const sdk = path.join(home, 'sdk');
  return {
    home,
    sdk,
    jdk: path.join(home, 'jdk'),
    adb: path.join(sdk, 'platform-tools', exe('adb')),
    emulator: path.join(sdk, 'emulator', exe('emulator')),
    cmdlineTools: path.join(sdk, 'cmdline-tools', 'latest'),
    avdmanager: path.join(sdk, 'cmdline-tools', 'latest', 'bin', bat('avdmanager')),
    /** The emulators' folder: PWT_ANDROID_AVD_HOME (tests keep theirs apart), else in the tools folder. */
    avdHome: process.env.PWT_ANDROID_AVD_HOME ? path.resolve(process.env.PWT_ANDROID_AVD_HOME) : path.join(home, 'avd'),
  };
}

export type AndroidTools = ReturnType<typeof androidPaths> & {
  javaHome: string;
  /** Environment variables the tools need. */
  env: Record<string, string>;
};

let cached: { at: number; result: AndroidTools | { missing: string } } | undefined;

/** The tools, or what's missing (then: the Android tab). Looked up again after a minute. */
export function androidTools(): AndroidTools | { missing: string } {
  if (cached && Date.now() - cached.at < 60_000) return cached.result;
  cached = { at: Date.now(), result: find() };
  return cached.result;
}

/** After installing: look again now. */
export function forgetTools() {
  cached = undefined;
}

function find(): AndroidTools | { missing: string } {
  const tools = androidPaths();
  const named: [string, string][] = [
    ['adb', tools.adb],
    ['the emulator', tools.emulator],
    ['avdmanager', tools.avdmanager],
  ];
  const absent = named.find(([, file]) => !existsSync(file));
  if (absent) return { missing: `${absent[0]} isn't installed: install the tools on the Android tab` };
  const javaHome = findJdk(tools.jdk);
  if (!javaHome) return { missing: 'no JDK 17 or later: install the tools on the Android tab' };
  return {
    ...tools,
    javaHome,
    env: {
      JAVA_HOME: javaHome,
      ANDROID_HOME: tools.sdk,
      ANDROID_SDK_ROOT: tools.sdk,
      ANDROID_AVD_HOME: tools.avdHome,
      // Our emulators use ports 5600–5699: an adb server started anew (after something stopped it) finds them there too.
      ADB_LOCAL_TRANSPORT_MAX_PORT: '5699',
    },
  };
}

/** JAVA_HOME when it's 17 or later, else the one in the tools folder. */
export function findJdk(own: string): string | undefined {
  return [process.env.JAVA_HOME, own].find((h): h is string => !!h && javaVersion(h) >= 17);
}

export function javaVersion(home: string): number {
  const java = path.join(home, 'bin', exe('java'));
  if (!existsSync(java)) return 0;
  const r = spawnSync(java, ['-version'], { encoding: 'utf8', windowsHide: true });
  const m = /version "(\d+)(?:\.(\d+))?/.exec(`${r.stderr}${r.stdout}`);
  if (!m) return 0;
  return m[1] === '1' ? Number(m[2]) : Number(m[1]);
}

export interface InstalledImage {
  version: number;
  api: number;
  /** The SDK package (avdmanager's -k). */
  package: string;
  dir: string;
}

/** The Android versions installed (emulator images with Google Play for this processor). */
export function installedImages(sdk = androidPaths().sdk): InstalledImage[] {
  const root = path.join(sdk, 'system-images');
  if (!existsSync(root)) return [];
  const out: InstalledImage[] = [];
  for (const name of readdirSync(root)) {
    const dir = path.join(root, name, 'google_apis_playstore', ABI);
    const props = path.join(dir, 'source.properties');
    if (!existsSync(props)) continue;
    const api = Number.parseInt(/AndroidVersion\.ApiLevel=(\S+)/.exec(readFileSync(props, 'utf8'))?.[1] ?? '', 10);
    const version = androidVersion(api);
    if (version === undefined) continue;
    out.push({ version, api, package: `system-images;${name};google_apis_playstore;${ABI}`, dir });
  }
  return out.sort((a, b) => b.version - a.version);
}
