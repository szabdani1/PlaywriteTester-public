# Setting it up with a real project

A checklist for the first day on the machine that has the real repos (for
example a Blazor frontend with a dockerized backend). Every step is plain YAML
in your app's folder (`workspace/apps/<app>/`: the top bar's **New app…** makes
one) or a page of the app; the app reloads the files as you save.

## 1. Install and start

1. Copy this folder over (without `node_modules/`, `.pwt/`, `.pwt-e2e/`).
2. Double-click `Start-PlaywriteTester.cmd`. The first start installs everything
   (Node packages, Playwright's Chromium) and builds the UI.
3. `npm test` checks the install (about 20 s).

It behaves like a normal app: closing its window quits it and everything it
started (services, Docker containers, browsers); nothing keeps running.

**Testing a deployed site** (the app runs elsewhere, e.g. a test server): the
Project page is all it takes: the site's address and the accounts (with their
2FA keys); then routines and test plans, see
[Project, Routines, Test plans](../README.md#project-routines-test-plans-history). Section 2
below is for running the projects on this PC.

## 2. Describe the projects

The app's `projects/` gets one file per repo (start from
`backend.yaml.example`):

- **Backend** (only serves the UI, not tested itself): `runner: compose`, its
  `docker-compose.yml`, a health check, and a `reset` hook that puts the data
  back to a known state (a seed script, a database restore). Test plans can reset
  before each routine, so routines can rely on the data.
- **Frontend**: `runner: process` with its dev server, e.g. for Blazor
  `command: dotnet watch --project src/Web --non-interactive`, `url` and
  `healthcheck` on its port, `dependsOn: [backend/stack]`.

Then an environment in the app's `environments/` with both projects; the
frontend on `"@working"` (your repo folder as it is, uncommitted changes
included). Pick it in the top bar: its services start.

The Mailbox demo is an app of its own (`workspace/apps/mail/`): it can be
deleted once the real ones work.

## 3. Accounts, routines, test plans

- **Project → Add an account** for each test user: username, password, and
  the 2FA key if it signs in with a code. Where a site (Release) has other
  values for the same user, open the account and pick that site under
  **Values for**.
- **Routines → New routine** records a routine in the live browser: clicks,
  typing, hover menus, uploads, iframes. Sign in by typing the account's
  variables; end each checkpoint with a check. Click a request a step makes
  to make a variant of its answer (an error, no answer), with what the page
  must show then. Code routines go in the app's `routines/**/*.spec.ts`
  (`import { test, expect } from '@pwt/routine'`).
- **Test plans → New test plan** puts routines in order (one sends, a later one
  checks it arrived), with the sizes and input they run with and the
  variables they share.
