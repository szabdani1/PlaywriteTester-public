// API endpoints by name: "GET /api/orders/:id" (other origins keep their host:
// "GET api.example.com/v1/rates"). How a request's URL becomes that name, and
// the name's parts.

/** "GET /api/cart/:id" → method, path; "GET api.example.com/v1/x" → with the host. */
export function parseEndpointKey(key: string): { method: string; host?: string; path: string } {
  const space = key.indexOf(' ');
  const method = key.slice(0, space);
  const rest = key.slice(space + 1);
  if (rest.startsWith('/')) return { method, path: rest };
  const slash = rest.indexOf('/');
  return slash < 0 ? { method, host: rest, path: '/' } : { method, host: rest.slice(0, slash), path: rest.slice(slash) };
}

/** An endpoint: method and path with ids as ":id"; the host only for other origins than the app's. */
export function endpointOf(method: string, url: string, entryOrigin?: string): { key: string; method: string; path: string; host?: string; query: string[] } | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  const path = u.pathname
    .split('/')
    .map((seg) => {
      try {
        return isId(decodeURIComponent(seg)) ? ':id' : seg;
      } catch {
        return seg;
      }
    })
    .join('/');
  let sameOrigin = false;
  try {
    sameOrigin = !!entryOrigin && u.origin === new URL(entryOrigin).origin;
  } catch {
    /* no entry URL */
  }
  const host = sameOrigin ? undefined : u.host;
  return { key: `${method} ${host ?? ''}${path}`, method, path, ...(host ? { host } : {}), query: [...new Set(u.searchParams.keys())].sort() };
}

function isId(seg: string): boolean {
  return (
    /^\d+$/.test(seg) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg) ||
    /^[0-9a-f]{12,}$/i.test(seg) ||
    (seg.length >= 16 && /\d/.test(seg) && /^[\w-]+$/.test(seg))
  );
}
