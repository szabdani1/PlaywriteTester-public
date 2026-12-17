# Queues at scale: plan

Status: approved 2026-10-20 ("lets make it as an alternative; if I don't like
it we will make something different"). Target: ~20 sizes × ~30 routines (about
5,000–7,000 runs) in a couple of hours, every screen still there to look at.

## Measured (the Mail queue, 84 runs)

2 min 24 s, 1.7 s per run with 8 side by side; ~1 MB per run, 85% of it the
trace's screen recording (36 JPEG frames). The page snapshots (130 KB) are what
the path draws its exact pictures from.

## 1. Compact queue runs (the alternative)

A queue's \`detail\`: \`compact\` (default) or \`full\`. Compact: the trace keeps
the page snapshots (every step can be opened in the path, drawn exactly at 2×)
without the screen recording and sources; the final picture is a 1× JPEG. A
routine run on its own stays full. Expected: ~150–250 KB per run, less CPU.

## 2. The app stays responsive

- Secret values are scrubbed from traces on a background thread (it was the
  app's main thread: runs' calls to it timed out while several finished).
- A queue run's record is saved at most once a second, and sent to the UI as a
  summary (counts, the routines) at most a few times a second; the results
  page reads the full record and its runs (only that queue run's) itself.

## 3. Later

One Playwright process for a batch of runs (startup is ~1.4 s per run, spread
over the runs side by side: ~20 min for 7,000 runs).

## Proof

A load test against the Mailbox (its own daemon and workspace): many sizes ×
several routines with answers; it measures the time, the app's response time
while it runs, memory and disk per run.
