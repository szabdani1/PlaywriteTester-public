// What the API needs from the rest of the daemon: the services index.ts creates.
import type { AppState } from '../app.ts';
import type { ChecksManager } from '../checks/manager.ts';
import type { Apps } from '../config/apps.ts';
import type { Workspace } from '../config/workspace.ts';
import type { AndroidManager } from '../devices/android/manager.ts';
import type { ScreenHub } from '../devices/screen-hub.ts';
import type { SessionManager } from '../devices/sessions.ts';
import type { EnvironmentOrchestrator } from '../env/orchestrator.ts';
import type { EventBus } from '../events.ts';
import type { LogHub } from '../logs.ts';
import type { Paths } from '../paths.ts';
import type { RunManager } from '../runs/manager.ts';
import type { SecretStore } from '../secrets.ts';
import type { TwoFactorCodes } from '../two-factor.ts';

export interface ApiDeps {
  paths: Paths;
  bus: EventBus;
  logs: LogHub;
  workspace: () => Workspace;
  reloadWorkspace: () => Promise<void>;
  /** The apps tested here, and picking one (the workspace is the picked app's). */
  apps: Apps;
  useApp: (id: string) => Promise<void>;
  orchestrator: EnvironmentOrchestrator;
  sessions: SessionManager;
  runs: RunManager;
  /** The Android tab. */
  android: AndroidManager;
  checks: ChecksManager;
  hub: ScreenHub;
  /** How many app windows (UI event sockets) are connected. */
  onClients?: (count: number) => void;
  secrets: SecretStore;
  /** Accounts' 2FA codes. */
  codes: TwoFactorCodes;
  /** The running build, and the UI copy it serves. */
  app: AppState;
  /** Stops everything and exits; with restart, the launcher starts the app again. */
  quit: (reason: string, restart: boolean) => void;
}
