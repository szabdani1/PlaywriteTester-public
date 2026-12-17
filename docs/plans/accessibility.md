# Accessibility: plan

Status: approved 2026-10-21. The user: add the Accessibility tab back, its
parts reworked for the way the app works now (apps, routines, sizes, queues),
streamlined. Decisions: results come from runs **and** a live inspector of a
routine's screen; an issue found in a run is a **note** (the run still passes).

## In runs: every screen, on every size

A recorded routine's screens are its checkpoints: when a checkpoint's steps
have passed, the page is checked as it is then.

- **axe-core**: WCAG 2.x A/AA rules (best practices left out).
- **Reading order** (Playwright's ARIA snapshot): no level-1 heading, heading
  levels that skip, links with the same text going to different places.

Each finding keeps the screen (checkpoint, URL), the rule (impact, WCAG
criteria, what it means), the elements (their HTML, a locator, where they
are). Runs by keyboard skip it (the same screens on the same sizes as the
click pass); variants keep it (their error screens are screens too). A queue
can turn it off (`accessibility: false`). Code routines aren't checked (no
checkpoints to know the screens by).

Issues are notes: the results show a count per routine and size; the queue's
verdict doesn't change.

## The Accessibility tab

The current app's issues from the latest run of each routine (default and
variants), grouped by rule, worst first: which screens and which sizes have
it, the elements, the WCAG criteria. Filters: impact, size, routine. Each
place opens the run's path at that checkpoint.

**Inspect a screen**: pick a routine, one of its screens (checkpoints) and a
size; the live browser replays the routine to that screen, then:

- **Focus**: what a screen reader says for the focused element; Tab and
  Shift+Tab move it.
- **Tab order**: Tab through the screen; every stop drawn on the screen with
  its number, problems marked (no name, can't be seen, no focus outline,
  tabindex > 0, no role, keyboard trap).
- **Reading order**: the screen as a screen reader reads it (headings,
  landmarks, links, fields), clicking one shows it on the screen.
- **Audit**: the same checks as runs, now, with the elements shown.
- **Vision**: low vision and color blindness simulations, larger text,
  forced colors, reduced motion.

## Goes / changes

The old free-browsing Live page doesn't come back: the inspector opens a
routine's screen. The old per-run "accessibility" invariant becomes the
per-screen check above.
