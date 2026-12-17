# Starting, updating and closing like a normal app: plan

Status: implemented 2026-10-17; approved direction 2026-10-17 ("make it properly closeable when the app
is closed, like a normal app; nothing may be stuck when it isn't even running").

## 1. What went wrong

The app had been running since the day before when its code was updated and
the UI rebuilt. The running daemon kept the old code in memory but served the
new UI files from `apps/ui/dist`, so a page asked it for data it didn't have
and crashed. Separately: when the daemon is stopped hard (the console window
closed, a crash, Task Manager), what it started (the app's services, test
runs, Docker containers) is only cleaned up at the next start, and Docker
containers not even then.

## 2. Rules

1. **One version at a time.** A running daemon serves the UI it started with
   (a copy taken at start, in `.pwt/run/ui/`), so rebuilding never changes the
   page under it. It notices when its code was updated (`GET /api/app`:
   `outdated`) and the app says so with a **Restart** button; starting the app
   again while an older version runs replaces that one.
2. **Closing the window quits.** 5 s after the last app window closes (a
   reload reconnects within that) the daemon stops everything it started and
   exits; the launcher exits with it. If no window ever connects (it failed to
   open), it quits after 2 minutes.
3. **No console window to close by mistake.** The launcher's console only
   shows while it prepares (install, build); the app then runs in the
   background (logs in `.pwt/logs/app.log` and in the app's log panel).
4. **Nothing left behind, even after a hard stop.** A small background
   *keeper* starts the daemon and outlives it: when the daemon dies without
   stopping cleanly, it immediately kills what the daemon left (tracked
   process trees) and stops its Docker Compose projects (now recorded in
   `.pwt/run/compose.json`). The next start does the same, as a fallback.
5. **The window knows.** When the app stops (quit, restart, crash) the window
   says so instead of showing a broken page: restarting reloads it when the
   new version is up; stopped tries to close it.

## 3. Pieces

- `scripts/build-id.mjs`: a hash of the code the daemon runs (core, shared,
  routine sources, the built UI, package-lock.json); used by the daemon and
  the launcher.
- Daemon: `GET /api/app` (version, build, pid, startedAt, outdated,
  restartable), `POST /api/app/quit`, `POST /api/app/restart` (exit code 75:
  the keeper starts a fresh launcher); `hello` carries the build; an
  `app.stopping` event before it exits; compose projects recorded and reaped.
- `scripts/start.mjs`: foreground (checks, prepare, start the keeper, wait,
  open the window, exit) and `--keeper` (run the daemon, clean up after a hard
  stop, hand a restart to a fresh launcher). A running instance on the port:
  current → open a window; older → quit it (or, for versions without the quit
  API, end its process tree) and start fresh.
- `packages/core/src/cleanup.ts`: what the keeper runs after a hard stop.
- UI: restart banner, "restarting" / "stopped" screen, reload when the
  daemon's build changed.

## 4. Tests

End-to-end (own port and data folder, no window): the launcher starts the
app; closing the last window stops it and the demo shop's server; restart
brings up a new daemon; an update marks it outdated and starting again
replaces it; killing the daemon hard still leaves no demo server behind; with
no window the app quits by itself.

## 5. Implementation notes

Done 2026-10-17. `packages/core/src/app.ts` (build hash, outdated check
cached 10 s, the UI copy), `/api/app`, `/api/app/quit`, `/api/app/restart`
(409 when started from a terminal), `hello.build`, `app.stopping`; the window
wait and the close grace can be shortened with `PWT_WINDOW_WAIT_MS` and
`PWT_EXIT_GRACE_MS` (tests). Compose projects are recorded before `up` and
removed after `down`; leftovers are taken down with their files, or stopped by
their compose label. The launcher's takeover of a version from before
`/api/app` ends its process tree (Windows), after checking its command line.
Test: `tests/e2e/app-lifecycle.test.ts`.
