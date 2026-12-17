# Only what the tester's pages use: plan

Status: approved direction 2026-10-19. The user's words: "lets make a new
version of the app where we only have the currently active features so we
can know everything is working good, without wasteing time with the not
needed stuffs. Like we have the rest of the codes in the git repos". Every
feature is in the commit tagged `full-feature-set`; anything brought back
later starts from there, redone for the tester's pages.

## Stays

- **Pages**: Project (sites, accounts), Routines (list, editor, run dialog,
  results, a run's path), Queues (list, editor). The top bar (site picker,
  updates, the connection, theme), the sidebar, the log console.
- **The app**: starting and quitting like an app (launcher, cleanup,
  updates), the API and its guard, the workspace files, secrets and 2FA
  codes, sites and environments started on this PC (the demo).
- **Routines**: recording (clicks, typing, hover menus, drag, uploads,
  iframes, checks), replay, recorded and code routines, runs on sizes with
  click/tap and keyboard, the key request and its answers, variables, a
  run's path, notes on page errors, console errors and failed requests.
- **Queues**: checks with `by:` and `answers: true`, run by hand.
- **Demo**: Mailbox (`examples/demo-mail`).

## Goes

Checks after saves and commits, areas, tags, `affected`, `since`; the
command line and the pull-request report; baselines and layouts; responsive
tests and the synced view; accessibility; the network lab (overrides files,
response versions, the API map, function tests); history and storage
(shrinking); git; Android; several apps in one workspace; display settings;
Safari and Firefox; old-format conversion; the release build; the shop demo.
Their pages, API routes, code and tests go with them.

## Tests

Unit tests of what stays; end-to-end: the tester's flows (tester.test.ts),
starting and quitting (app-lifecycle), recording (recorder, against the
Mailbox), routines running (runs).
