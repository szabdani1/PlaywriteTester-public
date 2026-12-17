// The port for live browsers: what a device driver and its sessions offer.
import type { CompiledOverrides, ResolvedDevice, ScreenInput, SessionInfo, VisionSettings } from '@pwt/shared';
import type { Page } from 'playwright';

/** Callbacks a session uses to report what happens on the device. */
export interface SessionHooks {
  onUpdate(): void;
  onFrame(jpeg: Buffer): void;
  onConsole(level: 'info' | 'warn' | 'error', text: string): void;
}

/** A live device the user (or a routine) can see and drive. */
export interface DeviceSession {
  readonly id: string;
  info(): SessionInfo;
  navigate(url: string): Promise<void>;
  history(action: 'back' | 'forward' | 'reload'): Promise<void>;
  setDevice(device: ResolvedDevice): Promise<void>;
  setOverrides(overrides: CompiledOverrides | null): Promise<void>;
  input(event: ScreenInput): void;
  screenshot(): Promise<Buffer>;
  startScreencast(): Promise<void>;
  stopScreencast(): Promise<void>;
  close(): Promise<void>;
  /** The underlying Playwright page, e.g. for the recorder. */
  playwrightPage(): Page;
  /** Sees user input before it reaches the device (the recorder). */
  setInterceptor?(interceptor: InputInterceptor | null): void;
  setLabel?(label: string | undefined): void;
  /** Low-vision simulation and accessibility settings; kept when the device changes. */
  setVision?(vision: VisionSettings): Promise<void>;
}

/** Hooks around user input in a live session. */
export interface InputInterceptor {
  /** Called before a mouse button press; returning true swallows the click. */
  pointerDown(x: number, y: number, button: string): Promise<boolean>;
  /** Called after the release reached the page (click vs drag is decided here). */
  pointerUp(x: number, y: number, button: string): Promise<void>;
  pointerMove(x: number, y: number): void;
  beforeKey(key: string): Promise<void>;
  afterKey(key: string): void;
  afterText(text: string): void;
  navigated(kind: 'goto' | 'back' | 'forward' | 'reload', url: string): void;
}

export interface DeviceDriver {
  createSession(opts: {
    id: string;
    device: ResolvedDevice;
    url?: string;
    label?: string;
    hooks: SessionHooks;
  }): Promise<DeviceSession>;
  dispose(): Promise<void>;
  /** Called when the browser stopped unexpectedly (its sessions are gone). */
  onCrash?: () => void;
}
