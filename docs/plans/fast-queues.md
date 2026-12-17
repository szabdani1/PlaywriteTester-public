# Fast queues: plan

Status: approved direction 2026-10-20. The user: a ~30-routine queue on ~10
sizes plus an emulated Android device must finish in a couple of hours at
most, ~100× faster than now, while every screen and component is still looked
at on every size and device ("I care about looking at every resolution to see
if the UI's every component is correct on every screensize and every device").

## Where the time goes (measured)

The Mail queue, 33 runs, 23 min: per run 39.5 s signing in (waiting for a
fresh 2FA code: one every 30 s, and a code works only once), 1.2 s of actual
test, 1.4 s starting Playwright. Runs went one after another.

## 1. One 2FA code per account, site and input, per queue run

Every run still goes through the sign-in screens on its own size and input:
the sign-in page, typing the username and password, submitting, the code page.
Only typing a fresh 2FA code and verifying it happens once:

- The first run that reaches an account's code step (`{<id>.code}`) in a
  queue run (for that site and input) types a fresh code; once its next check
  passes, it saves the browser's session (cookies, local storage) and the page
  it reached, to the daemon.
- Every other run that reaches the same code step waits for that session
  (others sign in meanwhile), loads it, opens that page and goes on with the
  first check after the code step (the inbox shows): that check proves the
  session works. The steps in between (typing the code, Verify) are skipped;
  the path says "Signed in with the session of the first run".
- No session (the first run failed, or 2 minutes passed): it types a fresh
  code itself. A session that doesn't work (the check fails): it fails, as it
  would have.

Code routines (spec files) sign in as they do; this is for recorded routines.

## 2. A routine's runs side by side

A queue keeps its order between routines (all of Anna's runs before Ben's:
Ben reads what Anna sent), but the runs of one routine (its sizes, inputs,
answers) run side by side, up to the number of CPU cores (at most 8;
`PWT_PARALLEL` changes it). Not with `reset: before-each` (each routine needs
the data reset right before it): those stay one after another. Stop on failure
stops after the routine whose run failed.

The progress line shows every run going on.

## 3. Later, if needed

One Playwright process per batch of runs instead of one per run (1.4 s per
run, less once runs go side by side); the Android emulator as one more
device, its runs one after another.

## Tests

Unit: the scheduler (stages, limits, reset). End to end: a queue on two sizes
types one fresh code per account and input, every run's path has the sign-in
page and the code page, and runs of a routine overlap in time.
