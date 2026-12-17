// The event socket to the daemon: keeps the query cache and the live stores up
// to date.
import { useQueryClient } from '@tanstack/react-query';
import { checkRunSummary, type CheckRunSummary, type RunInfo, type ServerEvent, type SessionInfo } from '@pwt/shared';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, wsUrl } from './api.ts';
import { appendLog, logStore } from './store.ts';

type Connection = 'connecting' | 'open' | 'closed';
const ConnectionContext = createContext<Connection>('connecting');
/** The daemon said it's stopping: restarting (an update) or quitting. */
export type Stopping = { restart: boolean; reason: string } | null;
const StoppingContext = createContext<Stopping>(null);

export const useConnection = () => useContext(ConnectionContext);
export const useStopping = () => useContext(StoppingContext);

/**
 * Keeps one WebSocket to the daemon and routes its events into the query
 * cache (workspace, env, sessions) and the high-frequency stores (logs, network).
 */
export function EventsProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<Connection>('connecting');
  const [stopping, setStopping] = useState<Stopping>(null);

  useEffect(() => {
    let ws: WebSocket | undefined;
    let retry: number | undefined;
    let attempt = 0;
    let disposed = false;
    /** The build of the daemon this page came from. */
    let build: string | undefined;

    const connect = () => {
      setStatus('connecting');
      ws = new WebSocket(wsUrl('/ws'));
      ws.onopen = async () => {
        attempt = 0;
        setStatus('open');
        // Resync everything after (re)connecting.
        void qc.invalidateQueries();
        logStore.set(await api.logs().catch(() => []));
      };
      ws.onmessage = (msg) => handle(JSON.parse(msg.data) as ServerEvent);
      ws.onclose = () => {
        if (disposed) return;
        setStatus('closed');
        retry = window.setTimeout(connect, Math.min(1000 * 2 ** attempt++, 8000));
      };
    };

    const handle = (event: ServerEvent) => {
      switch (event.type) {
        case 'hello':
          // Another version of the daemon answers now (it was restarted for an update): load its page.
          if (build && event.build !== build && !import.meta.env.DEV) {
            window.location.reload();
            return;
          }
          build = event.build;
          setStopping(null);
          break;
        case 'app.stopping':
          setStopping({ restart: event.restart, reason: event.reason });
          // Quitting: an app window closes with it (a normal tab can't, and says so instead).
          if (!event.restart) window.setTimeout(() => window.close(), 400);
          break;
        case 'workspace.changed':
          void qc.invalidateQueries({ queryKey: ['workspace'] });
          void qc.invalidateQueries({ queryKey: ['accounts'] });
          break;
        case 'env.state':
          qc.setQueryData(['env'], event.state);
          break;
        case 'log':
          appendLog(event.entry);
          break;
        case 'session.updated':
          qc.setQueryData<SessionInfo[]>(['sessions'], (prev = []) => {
            const exists = prev.some((s) => s.id === event.session.id);
            return exists ? prev.map((s) => (s.id === event.session.id ? event.session : s)) : [...prev, event.session];
          });
          break;
        case 'session.closed':
          qc.setQueryData<SessionInfo[]>(['sessions'], (prev = []) => prev.filter((s) => s.id !== event.sessionId));
          break;
        case 'recorder.updated':
          qc.setQueryData(['recorder', event.state.sessionId], event.state);
          break;
        case 'recorder.prompt':
          qc.setQueryData(['recorderPrompt', event.sessionId], event.prompt);
          break;
        case 'run.updated':
          qc.setQueryData(['run', event.run.id], event.run);
          // The runs of its test run, when a results page has them.
          if (event.run.checkRunId) {
            qc.setQueryData<RunInfo[]>(['checkRunRuns', event.run.checkRunId], (prev) => (prev ? [...prev.filter((r) => r.id !== event.run.id), event.run] : prev));
          }
          break;
        // The Android tab: emulators starting and stopping, an install's progress.
        case 'emulators':
        case 'android.job':
          void qc.invalidateQueries({ queryKey: ['android'] });
          break;
        case 'check.updated': {
          qc.setQueryData(['checkRun', event.run.id], event.run);
          qc.setQueryData<CheckRunSummary[]>(['checkRuns'], (prev) => {
            if (!prev) return prev;
            const rest = prev.filter((r) => r.id !== event.run.id);
            // A queued run cancelled before it started is dropped, not kept.
            if (event.run.status === 'cancelled' && !event.run.startedAt) return rest;
            return [checkRunSummary(event.run), ...rest].sort((a, b) => b.createdAt - a.createdAt);
          });
          break;
        }
      }
    };

    connect();
    return () => {
      disposed = true;
      clearTimeout(retry);
      ws?.close();
    };
  }, [qc]);

  return (
    <ConnectionContext.Provider value={status}>
      <StoppingContext.Provider value={stopping}>{children}</StoppingContext.Provider>
    </ConnectionContext.Provider>
  );
}
