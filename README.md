# PlaywriteTester

Record routines by using your app in a built-in browser, run them on many
screen sizes, by click, tap and keyboard, and as variants you make of their
requests' answers: the server down, a timeout, the backend's error. Made for testers:
six pages, **Project**, **Routines**, **Test plans**, **History**, **Accessibility** and **Android**.

## Quick start

Double-click **`Start-PlaywriteTester.cmd`**. The first time it installs what's
missing (dependencies, Playwright's Chromium) and builds the UI; then the app
opens in its own window (a Chrome app window: no tabs or address bar, its own
taskbar entry; Playwright's Chromium if Chrome isn't installed). It behaves like
a normal app:

- **Closing the window quits it**, with everything it started: the site's
  services (and their Docker containers), live browsers, runs. Nothing keeps
  running in the background.
- The console window only shows (minimized) while it starts; the app runs without
  one. Its log is in the app's log panel and in `.pwt/logs/app.log`. If starting
  fails, a message box says why.
- **Updates**: when the code changes while it runs (a `git pull`), the top bar
  shows **Update ready · Restart**; the window reloads with the new version.
  Starting it again while an older version runs replaces that one. A running
  app never mixes versions (it serves the UI it started with).
- If it ever stops without cleaning up (a crash, its process ended in Task
  Manager), what it started is stopped right away; the window says it isn't
  running and reconnects when you start it again.

For development:

```sh
npm install
npm run browsers   # once: downloads the Chromium build Playwright needs
npm run dev        # daemon on :4317 + UI on http://localhost:5173 (reloads on changes)
```

Then in the app (the demo is **Mailbox**, a small email app: `examples/demo-mail`):

1. Pick *Mailbox demo (local)* in the top bar (it starts on this PC).
2. **Project → Add an account**: `anna@mail.test` / `anna-pass-1`, 2FA key
   `JBSWY3DPEHPK3PXP` (and Ben: `ben@mail.test` / `ben-pass-1`,
   `KRSXG5CTMVRXEZLU`).
3. **Routines → New routine**: sign in as Anna in the browser (her username,
   password and current code are recorded as her variables), write to Ben,
   **Check element** on "Message sent". Click the request under "Click Send"
   to make a variant of its answer (no answer, an error); **Show me**, check
   what the page shows. **Run…**.

`npm run build && npm start` serves the built UI from the daemon on http://localhost:4317.

## Project, Routines, Test plans, History

**Apps and sites.** Every app you test has its own sites, accounts, routines
and test plans (only the sizes are shared): the top bar picks the **app** (or
**New app…**), then one of its **sites**. A site is an environment of the same
app (Dev, Release…): routines use relative addresses, so the same routine runs
on any site of its app. Picking another app stops the site that runs. Each app
is a folder, `workspace/apps/<app>/`; the paths below are inside it.

**Project**: the sites and the accounts.

- **Sites**: a name and an address (Test, Staging…): `environments/<id>.yaml`
  with only `entryUrl`. Picking one in the top bar checks that it answers. A
  site whose `projects` start on this PC (the demo) is started when picked.
- **Accounts**: name, username, password, and for two-step sign-in the
  **2FA key** (the setup key shown when it was turned on, e.g.
  `JBSWY3DPEHPK3PXP`, or the QR code's `otpauth://` link). The page shows the
  current code, as the account's authenticator app does, and the account's
  variables: `{anna.username}`, `{anna.password}`, `{anna.code}`. The
  password and the key are secrets (`account.<id>.password`,
  `account.<id>.totp`, encrypted in `secrets.local.yaml`); `accounts.yaml`
  has the rest.
- **A site's own values**: the same account often has another username,
  password or 2FA key on Release than on Dev. In the account's dialog, **Values
  for** picks a site: what you fill in there is used on that site only
  (`{anna.username}` and the rest type that site's values), the rest stays the
  account's own. The table shows which sites have their own values.

**Routines**: recorded by using the app (see *Recording routines*), or written
in Playwright code.

- **Variables**: the accounts' (username, password, 2FA code) and the
  routine's own (`Subject = Invoice {run}`). A typed step types a variable
  (**{ } variable…** on the step); recording a login, typing an account's
  username, password or current code records its variable. `{<id>.code}` is a
  fresh 2FA code made when it's typed, never one used before (the next run
  waits for the next code); a password is filled in only then, and never
  shows in a run's record. `{run}` is a code new each run (the same for every
  routine of a test run), `{date}`, `{time}`. A check can check a variable.
- **Signing in** is steps of the routine itself (the login, typing an
  account's variables).
- **Variants**: every step notes the API requests it makes (while recording
  and in a replay; saving keeps what each sent and got, secrets and tokens
  replaced, in `flows/<id>.calls.json`). The routine as recorded is its
  **Default**; a **variant** answers some of its requests otherwise: what you
  write (the status, headers and body, starting from the recorded answer;
  empty for none) or no answer at all (unreachable, cut, timeout, lost, slow).
  Click a request under a step, or + under Variants, to make one; it can
  change several requests. Each has its own checks (the default checks the
  URL; "server unreachable" checks the toast): **Show me** replays to the
  first step making one of its requests, with the changes in place, and the
  checks you add then are the variant's. A variant runs the steps up to that
  step, then its checks instead of the rest. Its answers never reach the
  backend, except *answer lost*, which says so.
- **Run**: on the routine's sizes (**Add a size** for your own) and with its
  input (click/tap, keyboard, both), as the default and every variant; the
  routine is done when all its variants have run ("3 of 4 variants passed").
  The results are a grid of variants by size
  (pictures, what failed, what the page showed), each cell opening the
  run's path.

**Test plans**: routines in order (one sends, a later one checks it arrived),
the sizes and input they run with, the variables they share (a variable with
the same name is the same in all of them; the test plan can set it), saved as
`plans/<id>.yaml`. What the page does unasked (page errors, console errors,
failed requests) is a note in these runs, not a failure.

- **Click** is the mouse on desktop sizes and taps on touch screens (a step
  that needs hover is a note: touch users can't hover); **keyboard** reaches
  everything by Tab and presses Enter or Space (a step fails where a keyboard
  user gets stuck, and the run lists what each click took); **both** runs
  each way.
- **Fast, without skipping screens.** A routine's runs (its sizes, inputs and
  variants) go side by side, up to the CPU cores (at most 8; `PWT_PARALLEL`);
  the routines keep the test plan's order (Ben reads after Anna sent). A 2FA code
  works once and comes every 30 s, so in a test run an account types a fresh
  code once per site and input: every run still goes through the sign-in
  screens on its own size (the sign-in page, the username and password, the
  code page), and the others then take the signed-in session of the run that
  typed the code (its cookies, local and session storage: OIDC clients such as
  Blazor WebAssembly keep their tokens there) and go on from the page it
  reached; the check after the code proves it works. A session is shared only
  while its token holds (an OIDC \`expires_at\`, less a minute), so runs never
  refresh a shared token; a site that doesn't take it gets a real sign-in on
  every run instead.

**History**: every routine run and test run of the picked app, newest first:
its result, the site, when and how long, how many of its runs passed or
failed. Filter by test plans or routines, failed or passed, or a name; a row opens
its results, the bin deletes it with its runs (nothing is deleted otherwise).

**Android**: real Android phones and tablets (emulators) as sizes. A routine
or a test plan picks "Pixel 8 · Android 15" like any size; on it the page is
Chrome on Android, every tap is a real one on the screen and typing goes
through Android's own keyboard (the email keyboard, the number pad, the
password keyboard), so the page gets as short as it really does while typing.
Like a web run, an Android run keeps a picture of every step: the whole device
screen right after it (the keyboard and the system bars in it), and at the step
that failed; its path shows them step by step. Each checkpoint and each moment
of typing is also checked for what breaks
on small screens: the field being typed in or a fixed bar under the keyboard,
sideways scrolling, text cut off, controls overlapping or too small to tap
(notes, never failures). A device has its Android version, text size, dark
mode and landscape. The page: the devices and their emulators (one starts in
about half a minute and stays up while the app runs; runs on it go one at a
time, by touch), the Android versions (installed from Google, with progress),
what breaks on the app's screens with the screens as they were, and a live
emulator screen (a click is a tap, typing goes through its keyboard) that can
open a routine at one of its screens. The tools and versions go into
`%LOCALAPPDATA%\PlaywriteTester\android` (`PWT_ANDROID_HOME`), no admin rights.

**Accessibility**: every screen of a recorded routine (each checkpoint, once
its steps passed) is checked when it runs, on every size: WCAG 2 A/AA
(axe-core), controls only a mouse can use, headings (no level 1, levels that
skip) and links with the same text going to different places. Runs by
keyboard skip it (the click pass checks the same screens); variants keep it
(their error screens are screens too). Issues are notes, never failures; a
test plan can turn it off. The page lists the app's issues from the latest run of
each routine, variant and size: by rule, worst first, with the screens and
sizes that have it (each opens the run's path at that screen). **Inspect a
screen** replays a routine (or a variant) to one of its screens in a live
browser: what a screen reader says for the focused element (Tab and
Shift+Tab move it), the tab order drawn on the screen with its problems, the
reading order, the audit, and vision simulations (low vision, color
blindness, larger text, high contrast, reduced motion).

## Recording routines

**Routines → New routine** opens the editor: the app runs in the built-in browser
and everything you do becomes a step.

- **Clicks** are recorded by *what* you clicked, using Playwright's own locator
  generator: `getByRole('button', { name: 'Send' })`, labels, test ids, text.
  Repeated elements are scoped to their card or row
  (`getByRole('listitem').filter({ hasText: 'Lunch on Friday' }).getByRole('link', …)`),
  never "the 3rd button". Clicks on background or plain text are ignored.
- **Typing** becomes one *Type* step per field; Enter is recorded as a key press.
  An account's username, password or current 2FA code becomes its variable;
  other passwords, card numbers and CVCs are recorded as **secrets** (see
  below), never as plain values.
- **Right-click** and **double-click** are recorded as such.
- **Hover-only menus** (CSS `:hover` flyouts): when you click an item in one, the
  recorder finds what has to be hovered to open it and records that *Hover* step first.
- **Drag and drop** (HTML5 or pointer-based) becomes one *Drag* step: what you
  picked up and the zone you dropped it on. Range sliders record their final value.
- **File uploads**: when the page opens a file chooser, the editor asks you for the
  file(s). They're stored in `flows/files/` and the step refers to them,
  so the routine can upload them again on any machine.
- **Iframes**, including cross-origin ones (payment fields, embedded logins): steps
  get a frame-aware locator, e.g.
  `locator('iframe[title="Card details"]').contentFrame().getByRole('textbox', { name: 'Card number' })`.
- **Dropdowns** open a picker over the page (native select popups don't show in
  the streamed screen) and record *Choose*.
- **Check element** turns the next click into a check (visible, has text, has value,
  count, hidden); **Check URL** checks the current address; **Checkpoint** starts a
  named section (a step in the path and in run results).
- **Replay** plays the steps in the browser, starting like a real run (no cookies or
  storage left from recording), and marks each one; steps can be edited
  (click any locator or value), reordered, deleted or made optional.
- **Save** writes `flows/<id>.yaml`; it then runs like any other routine.

Recordings work on every screen size: locators don't depend on layout, and when a
target is hidden the runner reveals it the way a user would: it clicks the control
that opens its container (`aria-expanded` + `aria-controls`, e.g. a phone menu), or
hovers its parents for hover-only menus, and shows that in the path. A routine
recorded on desktop runs on phones without changes.

### Secrets

Flow files only contain a secret's *name* (`secret: card-number`). Values live
**encrypted** in the app's `secrets.local.yaml` (gitignored), and an environment
variable `PWT_SECRET_<NAME>` (e.g. `PWT_SECRET_CARD_NUMBER`) overrides a value.
In the editor a secret shows as a chip; click it to change the value, or use the
lock button on any *Type* step to turn its value into a secret.

- **Encrypted at rest.** Each value is AES-256-GCM, bound to its secret's name.
  The key is made once per user and kept outside the workspace
  (`%LOCALAPPDATA%\PlaywriteTester\secrets.key`), protected by Windows (DPAPI):
  only your Windows user on this PC can read it, so a copied workspace, a
  backup or another user gets nothing. (macOS and Linux: a key file only you
  can read, `~/.local/share/PlaywriteTester/secrets.key`.)
- **By hand:** write `name: value` in the file in plain text; the app encrypts
  it the next time it reads the file.
- **Another PC or user:** values can't be read there (the editor's chip says
  so); enter them again.
- **Per site:** `card-number@staging` replaces `card-number` while *staging*
  is picked.
- **Never shown:** runs get the values in memory; after each test the daemon
  scrubs them from the Playwright trace (action parameters, DOM snapshots,
  request bodies) before anything else reads it, so the path and trace viewer
  show `Fill "•••"`; log lines (a backend logging request bodies, a routine's
  output) are scrubbed too; the API never returns a value.

### Archiving routines and test plans

The archive icon on a routine (or **Archive** on a test plan) moves it to
the app's `archive/`: it leaves the lists and can't run, but nothing is lost. The
**Archived** section at the bottom of the Routines page restores items or deletes
them permanently.

## Code routines

Routines can also be plain Playwright tests in the app's `routines/**/*.spec.ts`. The only
difference is the import:

```ts
import { test, expect, secret } from '@pwt/routine'; // instead of '@playwright/test'

test('send a message', async ({ page }) => {
  await test.step('sign in', async () => { /* … */ }); // ← a checkpoint
});
```

`@pwt/routine` adds an automatic fixture that streams the page to the app and
collects what the page does unasked. Run from the app, each run gets a generated
Playwright config with one project per size, `baseURL` = the site's address,
traces and screenshots on. Routines still work with the normal Playwright CLI
and the VS Code extension.

## Seeing what a run did

Every finished size in a run has a **path** (click its picture in the results,
or the *Path* button on the run), built from the run's Playwright trace:

- **Storyboard**: every click, fill and selection as a screenshot, grouped by
  `test.step`. A red dot marks where it clicked and an outline the element it hit;
  `→ /inbox` shows where a click led.
- **Step through**: one action at a time, with the exact moment it acted next to
  the screen after it settled (←/→ to move, space to play).
- **Trace viewer**: Playwright's own trace viewer, embedded (DOM snapshots,
  network, console, source).

Click any image to open it full screen: scroll to zoom (up to 400%, rendered at 2x
pixels), drag to pan, ←/→ for the previous/next action, T to switch between the
moment it acted and the result.

Screenshots of the action moments are exact DOM snapshots from the trace, not
screen-recording frames, which can lag a click by up to ~100 ms.

Everything the app produces is in `.pwt/` (never in your workspace): runs
(`.pwt/runs/<run>/`: the trace, screenshots, the path's images), test runs
(`.pwt/checks/`), worktrees of branches (`.pwt/checkouts/`), the log, and what
runs now (`.pwt/run/`). A run takes about 1–16 MB. **Nothing is deleted
automatically**: delete runs from their page.

The app only uses resources while they're needed: the live browser closes a
minute after its last session, sessions nobody watches close after 20 minutes
(2 hours if they hold a recording; `PWT_SESSION_IDLE_MINUTES`).

## Connecting your real projects

A deployed site needs only its address (**Project → Add a site**). To start
your own projects on this PC instead (a step-by-step checklist:
[docs/setup-with-a-real-project.md](docs/setup-with-a-real-project.md)):

1. Copy `workspace/apps/mail/projects/backend.yaml.example` to one `*.yaml` per repo
   in your app's `projects/` and
   point `repo.path` at it. Describe each service (`process` or `compose`), its
   health check, and the `reset` hook that restores baseline data (test plans can
   reset before each routine).
2. Add an environment in the app's `environments/` choosing a branch per project.
   `@working` = the repo folder as-is; any branch name = an isolated worktree under `.pwt/checkouts`.
3. Edit files while the daemon runs; it reloads them automatically.

Useful environment variables: `PWT_PORT` (default 4317), `PWT_WORKSPACE`,
`PWT_DATA`, `PWT_HEADED=1` (show the real Chromium window, for debugging).

## Tests

```sh
npm test           # code rules (architecture, leftovers), then unit tests (~20 s):
                   # schemas, the locator parser, variants and their network rules,
                   # values and 2FA codes, secrets + trace redaction, workspace
                   # loading, test plans, and the flow executor against a real Chromium
npm run test:e2e   # builds the UI, then end-to-end, four files at a time
npm run test:e2e -- tester runs   # only the files whose names contain a word
```

The end-to-end tests start their own daemons with a copy of
`tests/fixtures/workspace`. Each test file has its own ports (daemon 4410 + 10n,
its app 5290 + 10n) and folder (`.pwt-e2e/<file>/`), so four run side by side
(`PWT_E2E_CONCURRENCY` changes that), and they can run while the app is running
and never depend on your own `workspace/`. They cover the tester's way against
the Mailbox (accounts and their 2FA codes, never a code twice, sites,
variables shared in a test plan, variants checked and never reaching the backend,
recording as an account, Show me, accessibility, the six pages), Android
(a routine on an emulator, its settings, the live screen; skipped without the
Android tools), the recorder (every
interaction above, driven through the live screen like the UI does, against a
test shop in `tests/fixtures/shop`), code and recorded routines on several
sizes, the path, secret redaction, and starting and quitting like an app.

## How it fits together

The architecture, its layers and the rules that keep it clean are in
[docs/architecture.md](docs/architecture.md); `npm test` checks them
(`scripts/check-code.mjs`) along with leftovers (unused exports, CSS classes).

```
apps/ui            React UI (Vite). Talks to the daemon over HTTP + WebSockets.
  lib/             API client, react-query hooks, the event socket, formatting
  components/      shared pieces; views/: one page per route (path/, plans/, routines/)
packages/core      The daemon (layers, lowest first):
  errors.ts, ids.ts, logs.ts, events.ts, paths.ts, secrets.ts, two-factor.ts, app.ts
                   foundation: errors with their HTTP status, ids, logging, the event
                   bus, secret values and 2FA codes, the running build
  config/          the workspace: loads + validates YAML (bad files are issues, never
                   crashes), saves, archives; sizes
  env/             git worktrees per branch, service runners (process | compose),
                   health checks, reset hooks, cleaning up after a daemon that died
  devices/         DeviceDriver port; Chromium adapter; sessions, the recorder
  runs/            RunManager: Playwright config per run, results, findings, path,
                   trace redaction, one browser rendering trace snapshots
  checks/          test plans
  api/             HTTP + WebSocket adapter: routes/ per area, request validation
  index.ts         the composition root: creates and wires every service
packages/shared    Config schemas (zod), wire protocol, pure logic (variants, values),
                   and instrument/: what runs next to a Playwright page (the route
                   enforcer, the flow executor, screencast, 2FA codes)
packages/routine   What routines import: fixture + reporter that report back to the daemon,
                   keyboard and touch input, and the findings collector
workspace/         YOUR configuration: devices.yaml (the sizes, shared), and apps/<app>/
                   per app (its projects, sites, accounts, routines, flows, test plans;
                   its secrets.local.yaml stays local)
examples/          Mailbox, a small email app to try the tool without real projects
tests/             end-to-end tests (own daemon + workspace copy) and their fixtures
.pwt/              Tool-owned state (branch checkouts, runs, bookkeeping). Safe to delete.
```

`npm run release` builds the app as one zip for a Windows PC without its
sources (`release/PlaywriteTester-<version>-win-x64.zip`: its own Node.js, the
bundled app, `PlaywriteTester.cmd` and `GETTING-STARTED.md`; data and the
workspace go to the user's folders).

Every other feature the app once had (automatic checks, baselines, responsive
tests, the network lab, git, the command line) is in the git history: the
commit tagged `full-feature-set`.
