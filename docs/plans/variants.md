# Variants: plan

Status: approved 2026-10-20. The user: no preset network answers ("every
single routine will have different overrides"); show the request the routine
really made, with its JSON, and make variants of its answer by hand; each
variant has its own checks (the default checks the URL, "server unreachable"
checks a toast); a routine is done when all its variants have run. A variant
can change any of the routine's requests; a change applies from the step that
makes the request.

## The model

A routine has its **default** (as recorded, the real backend, its own checks)
and **variants**:

```yaml
variants:
  - id: inbox-expired
    name: Session expired on the inbox
    changes:                       # any requests the routine makes
      - request: GET /api/messages
        respond: { status: 401, body: { error: Sign in first. } }
    expect:                        # what the page must show then
      - { action: expect, assert: text, target: "getByRole('alert')", value: Sign in first }
```

A change answers with what you wrote (a status, headers, a body: JSON or
text, possibly empty) or gives no answer (`unreachable`, `cut`, `timeout`
with its seconds, `lost`: the server got it, the page never hears back) or
the real answer late (`slow`). There are no ready-made answers; the editor
starts a change from the request's recorded answer.

Each step remembers the requests it made (`calls: [POST /api/login]`, saved
from the recording and every replay). A variant runs the routine's steps up
to the first step that makes one of its requests, then a checkpoint
"Variant: <name>" (its changes apply from there), that step, and the
variant's checks instead of the rest.

What a request really sent and got (its URL, method, request body, status,
response headers and body; secret values replaced) is kept next to the routine:
`flows/<id>.calls.json`, written when the routine is saved.

## The editor

A routine's **Variants** list: **Default** (its own checks), then each variant
with its changes in words ("GET /api/messages → 401 {error…}", "POST
/api/messages → no answer") and its checks. **New variant**: a name, then its
changes: pick a request (each with what it sent and got, as recorded); answer
it otherwise (edit the status, headers, body) or not at all. **Show me** opens
the browser at that step with the changes in place; the checks recorded then
are the variant's.

## Results

A routine is done when all its variants have run: the grid's rows are Default
and each variant, and the routine says "3 of 4 variants passed".

## Goes

The key request (a step's \`request:\`), answers and their presets (the demo's
eleven answers, the built-in HTTP error kinds in the dialog).
