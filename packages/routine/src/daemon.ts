// Calls from a run's test worker to the app (the daemon on this PC): tried
// again when they can't connect, since the app can be busy for a moment (e.g.
// while several runs finish at once). An answer, even an error, is final.

/** Waits before each retry. */
const RETRY_MS = [500, 1000, 2000, 4000];

export async function daemonFetch(url: string, init: RequestInit): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetch(url, init);
    } catch (err) {
      if (attempt >= RETRY_MS.length) throw err;
      await new Promise((r) => setTimeout(r, RETRY_MS[attempt]));
    }
  }
}
