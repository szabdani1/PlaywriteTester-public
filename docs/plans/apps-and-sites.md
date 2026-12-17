# Apps, and their sites: plan

Status: approved direction 2026-10-19 ("lets try it"). The user tests several
apps (each with its own addresses, users and routines), and each app on several
environments that are the same app (Dev, Release…).

## The model

- An **app** has its own **sites** (Dev, Release, Local…), **accounts**,
  **routines** and **queues**. Apps share nothing but the sizes.
- The top bar picks the **app**, then one of its **sites**. The three pages
  show only the picked app's things. Picking another app stops the site that
  runs (it belongs to the other app).
- A **routine belongs to the app**, not to a site: it uses relative addresses,
  so it runs on any site of its app.
- An **account** has its values (username, password, 2FA key), and a **site
  can have its own** (any of them): `{anna.username}`, `{anna.password}` and
  `{anna.code}` give the picked site's values.

## Files

```
workspace/
  devices.yaml              the sizes, shared by every app
  apps/<app>/
    app.yaml                its name
    environments/*.yaml     its sites (an address, or projects started on this PC)
    projects/*.yaml         its projects started on this PC
    accounts.yaml           its accounts; a site's own username under `sites:`
    secrets.local.yaml      its secrets (encrypted); a site's own value is
                            `<name>@<site>` (account.anna.password@release)
    flows/ routines/ checks/ archive/
```

The app picked is remembered in `.pwt/app.json`. Without any app, the daemon
makes `apps/my-app/` ("My app") so there's always one. Runs and queue runs say
which app they belong to; each app's pages list only its own.

## In the daemon

- `Workspace.load(appRoot, dataDir, sharedRoot)`: an app's folder, with the
  sizes from the workspace root. Everything that wrote under the workspace root
  for an app (queues, flows, archive, secrets, runs' `filesDir` and
  `PWT_WORKSPACE`) uses the app's folder.
- `SecretStore` reads the picked app's file.
- API: `GET /api/apps` (the apps, the picked one), `POST /api/apps` {name}
  (makes and picks it), `POST /api/apps/:id/use` (picks it: stops the running
  site, reloads). `PUT /api/accounts/:id` takes `site`: the values given are
  that site's own. `DELETE /api/accounts/:id/sites/:site` drops them.
- Usernames for `{x.username}` are the running site's.

## In the UI

- Top bar: the app picker (with **New app…**) before the site picker.
- Project page: the account dialog gets a site picker: "Every site" or one
  site, whose own values replace the account's there. The accounts table shows
  which sites have their own.

## Tests

Unit: loading an app folder with shared sizes, a site's own username. End to
end (tester.test): two apps kept apart; a site's own password and username
typed when that site runs.
