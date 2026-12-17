// The daemon's HTTP API, one function per call.
import type {
  A11yAudit,
  A11yFocus,
  A11yReport,
  AndroidJob,
  AndroidState,
  AccountInfo,
  AppInfo,
  ArchivedItem,
  CheckConfig,
  CheckInput,
  CheckRunInfo,
  CheckRunSummary,
  CreateCheckRunRequest,
  CreateRunRequest,
  DeviceConfig,
  EnvironmentConfig,
  EnvState,
  FlowConfig,
  FlowStep,
  LogEntry,
  ReadingItem,
  RecordedCalls,
  RecorderAnswer,
  RecorderMode,
  RecorderState,
  RoutineInput,
  RunInfo,
  RunPath,
  SessionInfo,
  TabWalk,
  TwoFactorCode,
  Variant,
  VisionSettings,
  WorkspaceSnapshot,
} from '@pwt/shared';

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = res.headers.get('content-type')?.includes('application/json') ? await res.json() : undefined;
  if (!res.ok) throw new Error(data?.error ?? `${res.status} ${res.statusText}`);
  return data as T;
}

export const api = {
  workspace: () => request<WorkspaceSnapshot>('GET', '/api/workspace'),
  reloadWorkspace: () => request<WorkspaceSnapshot>('POST', '/api/workspace/reload'),
  /** Picks an app (the running site stops: it's the other app's). */
  useApp: (id: string) => request<WorkspaceSnapshot>('POST', `/api/apps/${encodeURIComponent(id)}/use`),
  /** A new app, picked right away. */
  createApp: (name: string) => request<WorkspaceSnapshot>('POST', '/api/apps', { name }),

  accounts: () => request<AccountInfo[]>('GET', '/api/accounts'),
  /** A password or key left out stays as it is; a null key is removed. */
  /** With `site`: that site's own values (the account's stay as they are). */
  saveAccount: (id: string, account: { name: string; username: string; password?: string; totpKey?: string | null; site?: string }) =>
    request<AccountInfo>('PUT', `/api/accounts/${encodeURIComponent(id)}`, account),
  deleteAccount: (id: string) => request<void>('DELETE', `/api/accounts/${encodeURIComponent(id)}`),
  /** The account's own values on this site again. */
  deleteAccountSite: (id: string, site: string) => request<AccountInfo>('DELETE', `/api/accounts/${encodeURIComponent(id)}/sites/${encodeURIComponent(site)}`),
  accountCode: (id: string) => request<TwoFactorCode>('GET', `/api/accounts/${encodeURIComponent(id)}/code`),
  saveSite: (id: string, site: { name: string; url: string }) => request<EnvironmentConfig>('PUT', `/api/sites/${encodeURIComponent(id)}`, site),
  deleteSite: (id: string) => request<void>('DELETE', `/api/sites/${encodeURIComponent(id)}`),
  addSize: (size: { name: string; width: number; height: number; type: 'phone' | 'tablet' | 'desktop' }) => request<DeviceConfig>('POST', '/api/sizes', size),
  removeSize: (id: string) => request<void>('DELETE', `/api/sizes/${encodeURIComponent(id)}`),

  env: () => request<EnvState>('GET', '/api/env'),
  activate: (envId: string) => request<EnvState>('POST', `/api/env/${envId}/activate`, {}),
  stop: () => request<EnvState>('POST', '/api/env/stop'),
  reset: () => request<EnvState>('POST', '/api/env/reset'),

  logs: (limit = 2000) => request<LogEntry[]>('GET', `/api/logs?limit=${limit}`),
  clearLogs: () => request<void>('DELETE', '/api/logs'),

  sessions: () => request<SessionInfo[]>('GET', '/api/sessions'),
  createSession: (deviceId: string, url?: string, label?: string) =>
    request<SessionInfo>('POST', '/api/sessions', { deviceId, url, label }),
  closeSession: (id: string) => request<void>('DELETE', `/api/sessions/${id}`),
  setSessionLabel: (id: string, label?: string) => request<SessionInfo>('POST', `/api/sessions/${id}/label`, { label }),
  navigate: (id: string, url: string) => request<SessionInfo>('POST', `/api/sessions/${id}/navigate`, { url }),
  history: (id: string, action: 'back' | 'forward' | 'reload') =>
    request<SessionInfo>('POST', `/api/sessions/${id}/history`, { action }),
  setDevice: (id: string, deviceId: string) => request<SessionInfo>('POST', `/api/sessions/${id}/device`, { deviceId }),
  screenshotUrl: (id: string) => `/api/sessions/${id}/screenshot?t=${Date.now()}`,

  runs: () => request<RunInfo[]>('GET', '/api/runs'),
  run: (id: string) => request<RunInfo>('GET', `/api/runs/${id}`),
  createRun: (req: CreateRunRequest) => request<RunInfo>('POST', '/api/runs', req),
  cancelRun: (id: string) => request<RunInfo>('POST', `/api/runs/${id}/cancel`),
  deleteRun: (id: string) => request<void>('DELETE', `/api/runs/${id}`),
  runFileUrl: (id: string, path: string) => `/api/runs/${id}/files/${path}`,
  runPath: (id: string, deviceId: string, testId: string) =>
    request<RunPath>('GET', `/api/runs/${id}/path?device=${encodeURIComponent(deviceId)}&test=${encodeURIComponent(testId)}`),

  recorder: (id: string) => request<RecorderState>('GET', `/api/sessions/${id}/recorder`),
  startRecording: (id: string, steps?: FlowStep[]) =>
    request<RecorderState>('POST', `/api/sessions/${id}/recorder/start`, steps ? { steps } : {}),
  stopRecording: (id: string) => request<RecorderState>('POST', `/api/sessions/${id}/recorder/stop`),
  setRecorderMode: (id: string, mode: RecorderMode) =>
    request<RecorderState>('POST', `/api/sessions/${id}/recorder/mode`, { mode }),
  setRecordedSteps: (id: string, steps: FlowStep[]) =>
    request<RecorderState>('PUT', `/api/sessions/${id}/recorder/steps`, { steps }),
  addCheckpoint: (id: string, name: string) =>
    request<RecorderState>('POST', `/api/sessions/${id}/recorder/checkpoint`, { name }),
  addUrlCheck: (id: string) => request<RecorderState>('POST', `/api/sessions/${id}/recorder/url-check`),
  answerRecorder: (id: string, answer: RecorderAnswer) =>
    request<RecorderState>('POST', `/api/sessions/${id}/recorder/answer`, answer),
  /** Shows one of a routine's variants in the editor's browser; checks recorded then are the variant's. */
  showVariant: (id: string, variant: Variant, inputs: RoutineInput[]) => request<RecorderState>('POST', `/api/sessions/${id}/recorder/show-variant`, { variant, inputs }),
  endVariant: (id: string) => request<{ steps: FlowStep[] }>('POST', `/api/sessions/${id}/recorder/end-variant`),
  setVariantSteps: (id: string, steps: FlowStep[]) => request<RecorderState>('PUT', `/api/sessions/${id}/recorder/variant-steps`, { steps }),
  replay: (id: string, inputs?: RoutineInput[]) => request<RecorderState>('POST', `/api/sessions/${id}/recorder/replay`, inputs ? { inputs } : {}),

  flow: (id: string) => request<FlowConfig>('GET', `/api/flows/${id}`),
  /** With `recorded`: what its requests sent and got in the recorder (kept next to it). */
  saveFlow: (flow: FlowConfig, recorded?: RecordedCalls) => request<FlowConfig>('PUT', `/api/flows/${flow.id}`, recorded ? { ...flow, recorded } : flow),
  flowCalls: (id: string) => request<RecordedCalls>('GET', `/api/flows/${id}/calls`),

  // ── Android ──
  android: () => request<AndroidState>('GET', '/api/android'),
  androidInstallTools: () => request<AndroidJob>('POST', '/api/android/tools'),
  androidHypervisor: () => request<AndroidJob>('POST', '/api/android/hypervisor'),
  androidAddVersion: (version: number) => request<AndroidJob>('POST', `/api/android/versions/${version}`),
  androidRemoveVersion: (version: number) => request<void>('DELETE', `/api/android/versions/${version}`),
  /** Adds an Android device (no id) or changes one. */
  androidSaveDevice: (device: AndroidDeviceInput, id?: string) => request<DeviceConfig>(id ? 'PUT' : 'POST', id ? `/api/android/devices/${id}` : '/api/android/devices', device),
  androidRemoveDevice: (id: string) => request<void>('DELETE', `/api/android/devices/${id}`),
  androidStart: (id: string) => request<void>('POST', `/api/android/devices/${id}/start`),
  androidStop: (id: string) => request<void>('POST', `/api/android/devices/${id}/stop`),
  /** What breaks on the app's screens on Android devices (latest runs). */
  androidLayout: () => request<A11yReport>('GET', '/api/android/layout'),

  // ── accessibility ──
  /** The current app's issues, from the latest run of each routine (and variant) on each size. */
  accessibility: () => request<A11yReport>('GET', '/api/accessibility'),
  /** Replays a routine (or one of its variants) in a live browser up to one of its screens. */
  a11yScreen: (sessionId: string, screen: { routineId: string; variantId?: string; step: number }) => request<SessionInfo>('POST', `/api/sessions/${sessionId}/a11y/screen`, screen),
  a11yFocus: (sessionId: string) => request<A11yFocus>('GET', `/api/sessions/${sessionId}/a11y/focus`),
  a11yPress: (sessionId: string, key: string) => request<A11yFocus>('POST', `/api/sessions/${sessionId}/a11y/press`, { key }),
  a11yWalk: (sessionId: string) => request<TabWalk>('POST', `/api/sessions/${sessionId}/a11y/tab-walk`, {}),
  a11yReading: (sessionId: string) => request<ReadingItem[]>('GET', `/api/sessions/${sessionId}/a11y/reading`),
  a11yAudit: (sessionId: string) => request<A11yAudit>('POST', `/api/sessions/${sessionId}/a11y/audit`),
  a11yLocate: (sessionId: string, target: { locator?: string; css?: string }) =>
    request<{ box: { x: number; y: number; width: number; height: number }; scroll: { x: number; y: number } }>('POST', `/api/sessions/${sessionId}/a11y/locate`, target),
  setVision: (sessionId: string, vision: VisionSettings) => request<SessionInfo>('PUT', `/api/sessions/${sessionId}/vision`, vision),
  deleteFlow: (id: string) => request<void>('DELETE', `/api/flows/${id}`),

  secrets: () => request<{ name: string; source: 'file' | 'env'; unreadable?: true }[]>('GET', '/api/secrets'),
  /** Stores a value under a new name made from the hint; returns the name. */
  createSecret: (hint: string, value: string) => request<{ name: string }>('POST', '/api/secrets', { hint, value }),
  setSecret: (name: string, value: string) => request<{ name: string }>('PUT', `/api/secrets/${encodeURIComponent(name)}`, { value }),

  /** Moves a routine or test plan to workspace/archive (restorable). */
  archiveRoutine: (id: string) => request<ArchivedItem>('POST', '/api/routines/archive', { id }),
  archiveCheck: (id: string) => request<ArchivedItem>('POST', `/api/checks/${id}/archive`),
  restoreArchived: (path: string) => request<ArchivedItem>('POST', '/api/archive/restore', { path }),
  /** Permanent. */
  deleteArchived: (path: string) => request<void>('POST', '/api/archive/delete', { path }),

  saveCheck: (check: CheckInput) => request<CheckConfig>('PUT', `/api/checks/${check.id}`, check),
  deleteCheck: (id: string) => request<void>('DELETE', `/api/checks/${id}`),
  /** Runs a saved test plan ({ checkId }) or a one-off one ({ check }). */
  createCheckRun: (req: CreateCheckRunRequest) => request<CheckRunInfo>('POST', '/api/check-runs', req),
  runCheck: (checkId: string) => request<CheckRunInfo>('POST', '/api/check-runs', { checkId }),
  /** Test runs for lists: counts and routines, not their items. */
  checkRuns: () => request<CheckRunSummary[]>('GET', '/api/check-runs'),
  /** The runs one test run made. */
  checkRunRuns: (id: string) => request<RunInfo[]>('GET', `/api/check-runs/${id}/runs`),
  checkRun: (id: string) => request<CheckRunInfo>('GET', `/api/check-runs/${id}`),
  cancelCheckRun: (id: string) => request<CheckRunInfo>('POST', `/api/check-runs/${id}/cancel`),
  /** With `runs`, the runs it made are deleted too. */
  deleteCheckRun: (id: string, runs: boolean) => request<void>('DELETE', `/api/check-runs/${id}${runs ? '?runs=1' : ''}`),

  /** The running daemon: its build, and whether the code on disk is newer. */
  app: () => request<AppInfo>('GET', '/api/app'),
  restartApp: () => request<void>('POST', '/api/app/restart'),
};

export function wsUrl(path: string): string {
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${path}`;
}

/** An Android device as the Android tab edits it. */
export interface AndroidDeviceInput {
  name: string;
  profile: string;
  version: number;
  fontScale: number;
  dark: boolean;
  landscape: boolean;
}
