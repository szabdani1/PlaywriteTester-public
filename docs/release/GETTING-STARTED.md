# PlaywriteTester: getting started

PlaywriteTester records routines by using your app in a built-in browser and
runs them on many screen sizes, by click, tap and keyboard, and with other
answers to their requests (the server down, a timeout, an error). This folder
is the whole app: no installation, no source code.

## What the PC needs

- Windows 10 or 11 (64-bit). Node.js isn't needed: it's in `node/`.
- Git, for projects that run a branch of a repository.
- Docker Desktop, for projects whose backend runs with Docker Compose.
- Internet on the first start: Chromium for the runs (about 150 MB, from
  Playwright's download site; behind a company proxy, set `HTTPS_PROXY`).

## Start

1. Unzip this folder anywhere you can write to (your user folder, the
   desktop; not Program Files).
2. Double-click **PlaywriteTester.cmd**. The first start downloads Chromium;
   then the app opens in its own window.
3. Closing the window quits the app and everything it started.

## Where things are

| | |
| --- | --- |
| Your workspace (apps, sites, accounts, routines, test plans) | `Documents\PlaywriteTester\workspace` (made on the first start); another folder: set `PWT_WORKSPACE` |
| The app's data (runs, history, the log) | `%LOCALAPPDATA%\PlaywriteTester\data` (the log: `data\logs\app.log`) |
| Secret values (passwords, 2FA keys) | encrypted for your Windows user in each app's `secrets.local.yaml` |
| Android tools (when you test an Android app) | `%LOCALAPPDATA%\PlaywriteTester\android`; installed on the **Android** page |
| Chromium | `%LOCALAPPDATA%\ms-playwright` |

## First steps

1. In the top bar: **New app…** for the app you test, then add a **site**
   (its address, e.g. https://test.example.com) and pick it.
2. **Project → Add an account** for each test user: username, password and,
   if it signs in with a code, its 2FA key.
3. **Routines → New routine**: click through the app; the steps are recorded.
   Click a request under a step to make a variant of its answer.
4. **Run…** on the sizes you pick. Several routines in order: **Test plans**.

The full guide: `app\docs\README.md`.

## A new version

Quit the app (close its window), unzip the new version next to this one and
start it from there. The workspace and the data stay where they are. Then
delete the old folder.

## Removing it

Delete this folder, `%LOCALAPPDATA%\PlaywriteTester` (data, Android tools)
and `%LOCALAPPDATA%\ms-playwright` (Chromium). Your workspace in
`Documents\PlaywriteTester` holds your tests: keep it or delete it.

## When something goes wrong

- **It doesn't start**: the console window that stays open says why, and so
  does `%LOCALAPPDATA%\PlaywriteTester\data\logs\app.log`.
- **Port 4317 is taken**: set `PWT_PORT=4320` (a user environment variable)
  and start again.
- **Chromium can't be downloaded** (a proxy): set `HTTPS_PROXY` to the
  company proxy and start again.
