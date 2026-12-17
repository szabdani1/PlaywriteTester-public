// Where a results page was opened from (History, a test plan, Routines): its back
// arrow goes there, also after opening one of its runs and coming back.
const KEY = 'pwt.resultsFrom:';

/** What to pass when opening a results page: navigate(to, fromHere(pathname)). */
export const fromHere = (pathname: string) => ({ state: { from: pathname } });

/** The page to go back to, and its name; remembered for this results page. */
export function backTo(resultsId: string, state: unknown, fallback: string): { to: string; label: string } {
  let from = (state as { from?: unknown } | null)?.from;
  try {
    if (typeof from === 'string') sessionStorage.setItem(KEY + resultsId, from);
    else from = sessionStorage.getItem(KEY + resultsId) ?? undefined;
  } catch {
    /* storage blocked: the state alone */
  }
  const to = typeof from === 'string' && from.startsWith('/') ? from : fallback;
  return { to, label: to.startsWith('/history') ? 'History' : to.startsWith('/plans/') ? 'the test plan' : to.startsWith('/plans') ? 'Test plans' : 'Routines' };
}
