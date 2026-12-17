// Glob patterns for checks.yaml (areas, watch.ignore, ignoreRequests).
//
//   **        any number of folders (or characters, in URLs)
//   *         anything except "/"
//   ?         one character except "/"
//   {a,b}     either
//   [abc]     one of
//
// A path pattern without "/" matches the file name at any depth, like
// .gitignore: `*.log` matches `logs/app.log`. Paths use "/" on every OS.

const cache = new Map<string, RegExp>();

export function globToRegExp(glob: string, opts: { anyDepth?: boolean } = {}): RegExp {
  const key = `${opts.anyDepth ? 1 : 0}${glob}`;
  let re = cache.get(key);
  if (re) return re;
  let src = '';
  let depth = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*') {
      if (glob[i + 1] === '*') {
        // "**/" also matches no folder at all.
        if (glob[i + 2] === '/') {
          src += '(?:.*/)?';
          i += 2;
        } else {
          src += '.*';
          i += 1;
        }
      } else src += '[^/]*';
    } else if (c === '?') src += '[^/]';
    else if (c === '{') {
      depth++;
      src += '(?:';
    } else if (c === '}' && depth > 0) {
      depth--;
      src += ')';
    } else if (c === ',' && depth > 0) src += '|';
    else if (c === '[') {
      const end = glob.indexOf(']', i + 1);
      if (end < 0) src += '\\[';
      else {
        src += `[${glob.slice(i + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\')}]`;
        i = end;
      }
    } else src += c.replace(/[.+^$()|\\\]]/g, '\\$&');
  }
  const anyDepth = opts.anyDepth && !glob.includes('/');
  re = new RegExp(`^${anyDepth ? '(?:.*/)?' : ''}${src}$`, 'i');
  cache.set(key, re);
  return re;
}

/** A URL against URL globs (`**` crosses "/", `*` doesn't). A glob without a scheme matches anywhere. */
export function matchesUrl(url: string, globs: readonly string[]): boolean {
  return globs.some((g) => {
    if (/^[a-z]+:\/\//i.test(g) || g.startsWith('**')) return globToRegExp(g).test(url);
    return globToRegExp(`**${g.startsWith('/') ? '' : '/'}${g}`).test(url) || globToRegExp(`**${g}**`).test(url);
  });
}
