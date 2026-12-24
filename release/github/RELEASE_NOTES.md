**Brightness Control v1.2.1** — reliability fixes for dock swaps and DDC/CI monitors. This release bundles the fixes tested in v1.2.1-rc.1 to rc.3.

## 🛠 Fixed

- **Dials recover after a dock swap.** When the Stream Deck reconnects, for example after moving a dock between Mac and PC, the plugin reads the connected monitors again on its own. Restarting the Stream Deck app is no longer needed. (#4)
- **No more red flash on slow monitors.** Monitor queries used to block the plugin while they ran. A DDC/CI monitor that was slow to answer could stall it long enough for the Stream Deck app to treat it as hung and disable it, which showed as a red flash on the dial. Queries now run in the background with bounded waits. (#4)
- **Far fewer `m1ddc` calls when it keeps failing.** If `m1ddc` fails repeatedly, the plugin pauses it with growing intervals instead of retrying every 2 seconds. With older `m1ddc` versions that crash while a Sidecar or AirPlay display is connected, this stops a constant stream of crash reports. Adding, removing or replugging a display, waking the Mac and reconnecting the Stream Deck end the pause right away. (#8)
- **No more jumps to 50 %.** When reading a monitor's brightness failed, the dial showed 50 % until the next successful read. It now keeps the last known value. (#4)

Thanks to @daspader for testing every combination of dock, monitor and `m1ddc` version, and to @Greenysmac for the crash report that pinned down the `m1ddc` loop.

## 💡 Recommended: m1ddc 1.3 or newer

For DDC/CI monitors, update with `brew upgrade m1ddc`. Older versions crash while a Sidecar or AirPlay display is connected (waydabber/m1ddc#45) and fail to read the current brightness on some monitors.

## 📦 Install

Download **`com.corrugator.brightness.streamDeckPlugin`** below and double-click it to install via the Stream Deck app. It installs over any previous version; dial assignments, presets and settings are kept. To check the download: `shasum -a 256 -c com.corrugator.brightness.streamDeckPlugin.sha256`.

## Requirements

- macOS 12 or newer
- Stream Deck App 6.9 or newer
- Stream Deck+ for the dial action; any keypad device for Brightness Preset
- *Optional:* `brew install m1ddc` (1.3 or newer) for non-Apple DDC/CI monitors

