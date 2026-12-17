# Architecture

How PlaywriteTester is built, and the rules that keep it that way. `npm test`
checks the rules marked ✔ (`scripts/check-code.mjs`); the compiler checks the
rest of "no leftovers" (unused locals and parameters are errors).

## 1. The parts

```
apps/ui            React app (Vite): pages, components, the API client
packages/core      The daemon: HTTP + WebSocket API, everything that runs things
packages/shared    Schemas, wire protocol and pure logic used everywhere;
                   instrument/: what runs next to a Playwright page
packages/routine   What routines import (@pwt/routine): fixture, flows, reporter
scripts/           Launcher (start.mjs), code checks, git guard
workspace/         The user's configuration (YAML, routines); the app's state is in .pwt/
```

Dependencies point one way: `ui → shared`, `routine → shared`, `core →
shared (+ routine's reporter path)`. Nothing imports the UI; `shared` imports
nothing of ours. The UI never imports `shared/instrument` (it needs
Playwright); ✔.

## 2. The daemon: ports and adapters, in layers

The daemon is a set of services with one composition root. Things the outside
world varies on are **ports** (interfaces) with **adapters**:

| Port | Adapters | Where |
| --- | --- | --- |
| `ServiceRunner` | process, docker compose | `env/runners.ts` |
| `DeviceDriver` / `DeviceSession` | Chromium (Playwright) | `devices/driver.ts`, `devices/chromium.ts` |
| `NetworkEnforcer` | Playwright routing (a variant's answers) | `packages/shared/src/instrument/enforcer.ts` |
| HTTP/WebSocket API | Fastify | `api/` |

Folders are layers; a folder may use its own layer and the layers below it,
never above (✔):

| Layer | Folders | What it is |
| --- | --- | --- |
| 0 foundation | `errors.ts`, `ids.ts`, `logs.ts`, `events.ts`, `paths.ts`, `secrets.ts`, `two-factor.ts`, `app.ts`, `browser-shim.ts` | errors with their HTTP meaning, ids, logging, the event bus, paths, secrets and 2FA codes, the running build |
| 1 configuration | `config/` | the workspace files: load, validate, save, archive; sites, accounts, sizes |
| 2 environments | `env/` | projects' services (processes, Compose), git, health checks, process bookkeeping |
| 3 live devices | `devices/` | live sessions, the recorder, the screen hub |
| 4 runs | `runs/` | running routines with Playwright Test, their traces, Path, findings |
| 5 features | `checks/` | test plans, built on runs |
| 6 API | `api/` | `server.ts` (plugins, errors, the event socket, the UI files), `routes/` one module per area, `validate.ts` request bodies, `deps.ts` what the API needs |
| 7 entry points | `index.ts` (composition root), `cleanup.ts` | wiring, process lifecycle |

**Services** (`*Manager` classes) own one feature's state and files. They get
their collaborators through a `deps` object (constructor injection) from
`index.ts`; none creates another service. They tell the rest of the app what
changed through the `EventBus` (`bus.emit`), which the API forwards to the
UI over the WebSocket; they never call the API layer.

**Who may call the API**: it listens on 127.0.0.1 only, and answers only
programs on this computer (no `Origin`: the CLI, test workers, scripts) and
PlaywriteTester's own pages (`Origin` = its own address). Another website open
in the browser (a form, a fetch, a WebSocket) and DNS rebinding (a foreign
`Host`) get 403: the API starts processes and changes files (`api/server.ts`).
The Vite dev server's proxy sends the daemon's own origin.

**Errors**: services throw `NotFoundError`, `ConflictError` or
`BadRequestError` (`errors.ts`); the API maps them to 404, 409 and 400. Input
is validated at the edge with zod (`api/validate.ts`, the workspace schemas in
`packages/shared/src/config.ts`).

## 3. State and formats

- **Workspace** (`workspace/`): the user's, versioned in their repository.
  Written only by explicit actions; YAML edits keep comments (yaml Document
  API).
- **App data** (`.pwt/`): the app's own, never in git: runs and test runs.
- **Running state** (`.pwt/run/`): what this daemon started (process trees,
  Compose stacks) and the UI copy it serves. A daemon that died is cleaned up
  after by the launcher's keeper, or by the next start.
- **Secrets** never on disk in plain text: `secrets.local.yaml` holds them
  encrypted (`secret-key.ts`: AES-256-GCM, the key outside the workspace,
  protected by Windows' DPAPI); scrubbed from traces (before anything reads
  them) and log lines.

## 4. Process lifecycle

`scripts/start.mjs` starts a hidden keeper that runs the daemon; closing the
last app window quits the daemon (everything it started stops); an update is
noticed (`GET /api/app`) and offered as a restart; a daemon that dies is
cleaned up after right away. Details: `docs/plans/app-lifecycle.md`.

## 5. The UI

```
lib/         API client, react-query hooks, the event socket, stores, formatting,
             what this browser remembers (prefs.ts)
components/  shared pieces (no routes)
views/       one page per route; a page with several files gets a folder
             (path/, plans/, routines/)
styles/      tokens.css (design tokens) + one sheet per area
```

Server state lives in react-query (`lib/queries.ts`), updated by WebSocket
events (`lib/events.tsx`); the log stream in a small store (`lib/store.ts`). `components/` never imports `views/`; a view imports
other views only inside its own feature folder (✔).

## 6. Conventions

- TypeScript strict, ES modules, run by tsx (no build step for the daemon).
- Every module starts with a comment saying what it is for.
- Names say what things are now (no names of removed features); no unused
  code, exports, CSS classes or dependencies (✔ partly, the compiler the rest).
- Tests: unit tests next to each package (`packages/*/test`), end-to-end tests
  against a real daemon, browser and app (`tests/e2e`: the Mailbox demo, and a
  test shop in `tests/fixtures/shop` for what the recorder must handle); new
  behaviour comes with a test.
