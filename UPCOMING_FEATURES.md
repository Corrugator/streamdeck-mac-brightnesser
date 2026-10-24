# Upcoming Features

Planned work, not yet implemented. Each item lists what it's waiting on
(a test, a decision, a release) and links the issue where it's discussed.

---

## LCD style switch — match Elgato's dial look

**Status:** Implemented on branch `feature/lcd-style`, ships with v1.3.0
after v1.2.1 is final.
**Source:** [Issue #3 — "Match styling of other plugins"](https://github.com/Corrugator/streamdeck-mac-brightnesser/issues/3) (danvpeterson)

A per-dial **LCD Style** setting with two options: **Brightnesser**, the
four-line layout with a status line (default), and **Elgato Default**,
Elgato's built-in `$B1` layout (title, icon, value, bar). `$B1` has no
hint line, so `Reconnecting…` and "No monitors found" take over the title
while they apply, and the Cycle position and press hint aren't shown.

Elgato's other built-in layouts were tried and left out: `$B2`'s red-to-
green gradient reads like a judgment, which doesn't fit brightness, and
`$A1` (no bar) adds nothing.

**Tested on hardware (2026-10-24):** all slots render, the icon shows,
value and bar follow the dial, switching and two styles side by side
work, the choice survives a restart, long names truncate earlier than in
Brightnesser (about 16 vs 25 characters) but stay readable. Not tested:
the `Reconnecting…` title, which needs an external monitor that drops out.

The original experiment is on the local branch `lab/lcd-style-switch`
and no longer needed.

---

## Contrast control

**Status:** Requested, not started.
**Source:** [Issue #6](https://github.com/Corrugator/streamdeck-mac-brightnesser/issues/6) (requested by daspader in #4)

Adjust monitor contrast alongside brightness.

- Only DDC/CI monitors can support it. `m1ddc` already reads and sets
  `contrast` the same way the plugin uses `luminance`.
- Apple displays and built-in panels (DisplayServices) have no contrast
  control; for them the option should be hidden or shown as unavailable.
- **Decision needed:** a separate Contrast dial action, or a mode on the
  existing dial. A separate action is simpler and leaves the brightness
  dial's behavior untouched.

---

## Identify for DDC/CI monitors

**Status:** Not started, cause understood.
**Source:** [Issue #7](https://github.com/Corrugator/streamdeck-mac-brightnesser/issues/7) (split out of #1, Greenysmac)

**Identify** and the red outline need a monitor's CoreGraphics display ID.
The helper reports that ID for every online display, DDC ones included,
but `getDisplays()` drops it for displays without DisplayServices support,
and the m1ddc entries built afterwards never get one.

**Approach:** carry the ID over to the matching m1ddc entry. Matching by
name breaks with two identical monitors; matching by UUID is robust if
m1ddc's UUID equals `CGDisplayCreateUUIDFromDisplayID` for the display —
check that first.

---

## Known issues to fix

### Diagnostic logging only records errors

`plugin.ts` sets the SDK logger to `error`, and the `DisplayManager` scope
inherits that level. With **Enable diagnostic logging** on, only
`logger.error` calls reach the log file; every `trace`/`info`/`warn` line
is dropped. Command failures and timeouts are logged as errors, so the
most useful lines do get through. Fix: raise the scope's level while the
toggle is on, and log the important trace lines at `info` or above (the
file target's floor is `debug` outside debug mode).

### Property Inspector names the wrong log folder

The help text under **Diagnostics** points to
`~/Library/Logs/ElgatoStreamDeck/` (the Stream Deck app's own logs). The
plugin writes to
`~/Library/Application Support/com.elgato.StreamDeck/Plugins/com.corrugator.brightness.sdPlugin/logs/`.

---

## Shipped

- **Brightness Preset buttons** ([#2](https://github.com/Corrugator/streamdeck-mac-brightnesser/issues/2)) — v1.2.0
- **Per-dial display assignment** ([#1](https://github.com/Corrugator/streamdeck-mac-brightnesser/issues/1)) — v1.1.0 RCs, stable in v1.2.0
