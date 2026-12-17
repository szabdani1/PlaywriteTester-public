// High-frequency streams (logs, network) in small stores outside react-query.
import { useSyncExternalStore } from 'react';
import type { LogEntry } from '@pwt/shared';

/** Minimal observable value for high-frequency data (logs, network) kept outside React Query. */
export class Store<T> {
  private listeners = new Set<() => void>();
  constructor(private value: T) {}

  get = () => this.value;

  set(next: T) {
    this.value = next;
    for (const l of this.listeners) l();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}

export function useStore<T>(store: Store<T>): T {
  return useSyncExternalStore(store.subscribe, store.get);
}

// ── Logs ────────────────────────────────────────────────────────────────

const MAX_LOGS = 5000;
export const logStore = new Store<LogEntry[]>([]);

let pendingLogs: LogEntry[] = [];
let logFlush = 0;

/** Batches incoming log lines into one update per frame. */
export function appendLog(entry: LogEntry) {
  pendingLogs.push(entry);
  if (!logFlush) {
    logFlush = requestAnimationFrame(() => {
      logFlush = 0;
      const next = logStore.get().concat(pendingLogs);
      pendingLogs = [];
      logStore.set(next.length > MAX_LOGS ? next.slice(-MAX_LOGS) : next);
    });
  }
}
