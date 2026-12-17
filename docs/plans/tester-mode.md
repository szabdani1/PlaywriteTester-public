# Made for testers: sites, accounts, routines, queues: plan

Status: implemented 2026-10-19 (steps 1–6); approved direction 2026-10-19. The user's words: "We need to make
more 'tester' friendly than 'developer' friendly, like now its way too
complex. Lets start from the basic. so keep everything but we will simplify
lot of stuff." Answers to the open questions: only real (deployed)
environments for now, no mock mode; 2FA from each account's authenticator
key (e.g. `JBSWY3DPEHPK3PXP`), its code made at the moment it's typed;
routines are still recorded by using the app, their steps editable as a
list. Then: "maybe do the responsive stuff make more sense if its 'check'
level one instead of routine level one?": yes, sizes and input belong to
where routines run (a queue, or the Run dialog), not to the routine (what it
does and what must show): a new size then isn't an edit of every routine,
and the same routine runs on one size in a quick queue and on all of them in
a full one.

## 1. What a tester sees

Three pages in the sidebar, nothing else:

| Page | What's on it |
| --- | --- |
| **Project** | The **sites** (a name and a URL: Test, Staging…), the **accounts** (name, username, password, 2FA key; the current code shown live), **how to sign in** (recorded once), and the **sizes** (predefined and custom; the ones ticked are the default). |
| **Routines** | Each routine: who it signs in as, its values, its steps, what its key request can answer and what the screen must show then, and its last results. **Run** runs it with every answer, on the default sizes (changeable in the Run dialog). |
| **Queues** | Routines in order, sharing values (the second checks what the first sent), on the sizes and with the input the queue picks, run together; their results. |

The top bar picks the **site** everything runs on. Every other page (checks
and environments as they were, live, responsive, accessibility, history,
baselines, the network lab, git, Android) is hidden, not removed: **Project →
Show all pages** brings them back, and every file and feature keeps working
underneath (the command line, the pull request gate).

## 2. Files (all in the workspace, as before)

- **Sites**: `environments/<id>.yaml` with `name` and `entryUrl` (no
  projects: nothing starts on this PC; picking one checks that it answers).
  Environments that start projects on this PC still show, marked so.
- **Accounts**: `accounts.yaml` (`id`, `name`, `username`); the password and
  the 2FA key are secrets (`account.<id>.password`, `account.<id>.totp`,
  encrypted in `secrets.local.yaml` like every secret). The key is the
  authenticator setup key (Base32), or the whole `otpauth://` link from the
  QR code. Codes: RFC 6238 (30 s, 6 digits, SHA-1 unless the link says
  otherwise).
- **How to sign in**: a recorded routine with `role: sign-in`
  (`flows/sign-in.yaml`), not listed among the routines. Its steps type "the
  account's username", "the account's password", "the account's 2FA code".
- **A routine** (`flows/<id>.yaml`) gets, all optional:
  - `account`: who it signs in as; `start: signed-out` for routines about
    signing in itself (they type the account's values themselves).
  - `inputs`: the values it types, by name: `{ name: Subject, value:
    "Invoice test {run}" }`. A step types or checks an input (`input:
    Subject`) instead of a fixed text. In a value: `{run}` (a code unique to
    this run of the routine or queue), `{date}`, `{time}`, `{<account
    id>.username}` (another account's username, e.g. the recipient).
  - the **key request**: on the step that makes it (`request: POST
    /api/mails` on the "Click Send" step).
  - `answers`: what else that request can answer, each with the checks the
    screen must pass then: `{ id, name, respond, ms?, expect: [steps] }`;
    `respond` is a built-in failure (`unreachable`, `timeout`, `slow`,
    `server-error`, `lost`…) or an answer written out (status, body).
- **Sizes**: devices (`devices.yaml`: the predefined ones, and custom sizes
  added on the Project page: name, width, height, phone/tablet/desktop).
  `project.yaml` keeps the project's own settings: the default sizes and
  input for running a routine on its own.
- **A queue**: `checks/<id>.yaml` with `answers: true`: its `devices` are
  the sizes, `input` is `click` (taps on touch screens), `keyboard` or
  `both`, and every routine runs with all its answers; `inputs` the queue
  shares.

## 3. How a run goes

- **Signing in**: before a routine that signs in as an account, the app
  signs that account in on the site, once (in its own browser, with the
  sign-in routine and a fresh 2FA code), and keeps the session (cookies,
  local and session storage) for 20 minutes: every run of the batch, on
  every size, starts signed in from it. A 2FA code is never used twice (the
  app waits for the next one when the last was used): sites refuse a reused
  code. A failed sign-in fails the run saying where ("Signing in as Anna:
  the 2FA code step failed: …"), with a screenshot.
- **Values** are worked out once per routine run or queue run, so `{run}`
  is the same in the routine that sends and the one that checks.
- **The grid**: one run per answer (as recorded, then each other answer) and
  per input (click on mouse sizes, taps on touch sizes, keyboard); each run
  has the sizes side by side. The Run dialog and the queue show the count
  before it starts ("2 answers × 3 sizes × click and keyboard = 12").
- **An answer's run**: the steps up to and including the key step, with the
  key request answering that way (from that step on), then the answer's
  checks instead of the rest. Made-up answers never reach the backend: no
  mail is sent, no data changes; `lost` (the backend did the work, the
  answer got lost) is the exception and says so.
- **What fails a run**: a step or a check that doesn't hold. Page errors,
  console errors and failed requests are shown as notes, not failures;
  accessibility is off. An answer without checks yet shows what the screen
  did ("Showed “Can't reach the server”", or silent, blank, stuck) so its
  check can be made from it.

## 4. The routine page

- **Recording**: pick the account first: the browser starts signed in as
  it (or signed out). Typing the account's username, password or current
  2FA code becomes those steps, never the values.
- **Requests**: every step shows the API requests it made (while recording
  and in a replay): `POST /api/mails → 201`. **Make it the key request** on
  one of them.
- **Answers**: add one from a list (unreachable, timeout, slow, server
  error, not found, an answer written out, starting from the recorded one).
  **Show me**: the browser replays up to the key step with that answer, and
  the checks made then (click the toast, "has text…") go to that answer.
- **Values**: each typed text can become a value (**Make it a value**);
  values are edited in one list; a check can use one ("has text {Subject}").
- **Run**: the sizes (the default ones ticked) and the input, then every
  answer on each.
- **Results**: the last run as a grid: answers down, sizes across (and the
  input), each cell its result and picture; a cell opens the run's path.

## 5. Decisions

- One key request per routine, as the user described ("override that last
  part"). Several later if needed.
- Accounts are the same on every site in this version (per-site values work
  underneath as `account.<id>.password@<site>`; the page doesn't show them).
- A routine run is a one-off queue of that routine: the same code runs
  routines and queues (the checks machinery: one run after another, cancel,
  results, the report).
- Runs of a routine run one after another (shared data); the sizes of each
  run side by side.
- Function tests, overrides, checks with devices and passes stay as they
  are (Show all pages); nothing is converted. Making function tests into
  routine answers is described in the migration doc.

## 6. Steps

1. Accounts and 2FA codes; sites and sizes saved from the app; the Project
   page; the sidebar with three pages and **Show all pages**; the site
   picker.
2. How to sign in: the sign-in routine, recording as an account, sessions
   kept and reused, routines that start signed in.
3. Values: in steps, in checks, in queues; `{run}`, `{date}`, `{time}`,
   another account's username.
4. The key request and its answers; running a routine (sizes, input,
   answers: the grid); the results.
5. Queues: the page, sizes and input, shared values, results.
6. Docs (README, a migration doc), unit tests (2FA codes against RFC 6238's
   own examples, values, the grid), end-to-end tests (the demo shop gets an
   account with 2FA; a routine signs in, sends something, a second checks
   it; answers judged).
