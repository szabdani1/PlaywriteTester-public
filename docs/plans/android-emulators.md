# Android emulators: plan

Status: approved 2026-10-22. The user: an Android tab; mobile views tested by
tapping only, with the real emulator keyboard, to see whether layouts break.
Scope picked: emulators as sizes in routines and test plans, mobile layout
checks, and an Android tab (devices, versions, a live emulator). Settings a
device can have: Android version, large font / display size, dark mode,
landscape. Later (separately): "what changed" picture comparison.

## What an emulator shows that our phone sizes don't

Phone sizes are desktop Chrome pretending (size, touch, user agent). A real
Android emulator has the on-screen keyboard (the page gets ~40% shorter: fixed
buttons and the field being typed in end up under it), real typing (email and
number keyboards, auto-capitalisation), Android Chrome's own bars, native
pickers, and the user's settings (font size, display size, dark mode,
rotation).

## How it works (proven by a spike, 2026-10-22)

- **Chrome on the emulator, driven by Playwright** (`_android`:
  `device.launchBrowser()`): the same page API, checks, traces and page
  snapshots as desktop runs. Experimental in Playwright; the old Appium code is
  in git (before e1b4bcd) if it ever falls short.
- **Real taps**: the element's place on the page, plus where Chrome's page
  sits on the screen, to screen pixels; then `adb shell input tap`. A
  synthetic (CDP) tap doesn't open the keyboard. Where the page sits is
  measured once per run by the page itself (an invisible layer for a moment,
  one real tap at a known spot, the page says where it felt it): Android's
  view-tree dump proved unreliable (a blinking text cursor, Chrome starting).
- **Real typing**: after the tap, `adb shell input text` goes through the
  on-screen keyboard (the spike: email keyboard with "@", the visible page
  shrank from 784 to 472 px).
- **Whole-screen pictures** (`adb screencap`): the keyboard and the system
  bars in sight. A run keeps one per screen (each checkpoint) and one each
  time something was typed (keyboard open); its final picture is one.
- **Emulators** (from the old code, simplified): one per Android device
  (`pwt-<device id>`), made when missing, cold-booted (~35 s), kept running
  while the app runs, stopped with it (by its own process, never by name).
  Android runs go one per emulator at a time.

## Devices

`devices.yaml` gets Android devices, picked like any size:

```yaml
- id: pixel-8-a15
  name: Pixel 8 · Android 15
  android: { profile: pixel_8, version: 15, fontScale: 1.3, dark: true, landscape: true }
```

Settings, applied after boot: Android version (13 and 15 installed here),
font scale (1, 1.15, 1.3; with it the display size), dark mode, landscape.

## Mobile layout checks (notes, like accessibility)

On every screen, and right after typing (keyboard open):

- the field being typed in is hidden (under the keyboard or off screen);
- a fixed or sticky bar or button is covered by the keyboard;
- the page scrolls sideways;
- text cut off or overlapping (clipped boxes, overlapping controls);
- tap targets under 48 dp.

They show on the Android tab (by device and screen) and as a count in results.

## The Android tab

- **Devices**: the Android devices (add, change, remove: profile, version and
  the settings above), each emulator's state (off, starting, ready, in a run).
- **Android versions**: installed ones, install or remove one (progress).
- **Layout issues**: from the latest runs on Android devices, by screen.
- **Live**: an emulator's screen in the app, tap and type (the real
  keyboard), open a routine at one of its screens.

## Not now

Picture comparison against an approved run (all sizes), native apps (the old
Appium path), real phones.
