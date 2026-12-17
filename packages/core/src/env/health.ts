// Health checks: a service is up when its URL answers or its port accepts
// connections.
import net from 'node:net';
import { delay } from './proc.ts';

export interface Healthcheck {
  url?: string;
  port?: number;
  timeoutSec: number;
}

/** One attempt: true if the service answers. */
export async function probe(hc: Healthcheck): Promise<boolean> {
  if (hc.url) {
    try {
      const res = await fetch(hc.url, { signal: AbortSignal.timeout(2000), redirect: 'manual' });
      return res.status < 500;
    } catch {
      return false;
    }
  }
  if (hc.port) {
    return new Promise((resolve) => {
      const socket = net.connect({ port: hc.port!, host: '127.0.0.1' });
      socket.setTimeout(1000);
      socket.once('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.once('timeout', () => {
        socket.destroy();
        resolve(false);
      });
      socket.once('error', () => resolve(false));
    });
  }
  return true;
}

/** Polls until healthy. Rejects on timeout or when `signal` aborts (e.g. the process died). */
export async function waitHealthy(hc: Healthcheck, signal: AbortSignal): Promise<void> {
  const deadline = Date.now() + hc.timeoutSec * 1000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    if (await probe(hc)) return;
    await delay(500);
  }
  throw new Error(`not healthy after ${hc.timeoutSec}s (${hc.url ?? `port ${hc.port}`})`);
}
