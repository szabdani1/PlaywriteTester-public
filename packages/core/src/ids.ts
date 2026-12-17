// Ids of what the app records (runs, check runs, function test runs, responsive
// tests): when it was made, then a few random characters, so ids sort by time
// and two made in the same second don't collide.

/** "20261017-142530-k3x9", with an optional prefix ("c20261017-…"). */
export function timeId(prefix = ''): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `${prefix}${stamp}-${randomId(4)}`;
}

/** Random lowercase letters and digits. */
function randomId(length = 8): string {
  let out = '';
  while (out.length < length) out += Math.random().toString(36).slice(2);
  return out.slice(0, length);
}
