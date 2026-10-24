import streamDeck, {
  action,
  DialAction,
  DialDownEvent,
  DialRotateEvent,
  DidReceiveSettingsEvent,
  SingletonAction,
  WillAppearEvent,
  WillDisappearEvent,
} from '@elgato/streamdeck';
import {
  Display,
  getDisplayNames,
  getDisplays,
  highlightDisplay,
  openDisplaySettings,
  refreshBrightness,
  resetDdcBackoff,
  setBrightness,
} from './display-manager';

/**
 * Press behavior per dial:
 * - 'cycle' (default): pressing advances THIS dial to the next display
 *   in the list (and persists the choice so it survives reload). A fresh,
 *   never-configured dial starts here.
 * - 'locked': the dial stays on its selected display. By default,
 *   pressing does nothing (consistent across Apple and DDC/CI monitors).
 *   Opt-in via pressOpensSettings to make press open System Settings →
 *   Displays.
 */
type Mode = 'locked' | 'cycle';

/**
 * LCD layout for the dial's touchscreen (issue #3).
 * - 'brightnesser' (default): our own four-line layout — monitor name,
 *   value, bar, and a status/hint line.
 * - '$B1': Elgato's built-in layout that other plugins use — title top,
 *   icon left, value right, bar below. It has no slot for the hint line;
 *   see emitFeedback for how degraded states stay visible.
 */
type LayoutStyle = 'brightnesser' | '$B1';

const CUSTOM_LAYOUT = 'layouts/brightness.json';

function layoutStyleFromSettings(settings: BrightnessSettings): LayoutStyle {
  return settings.layoutStyle === '$B1' ? '$B1' : 'brightnesser';
}

function layoutPathFor(style: LayoutStyle): string {
  return style === 'brightnesser' ? CUSTOM_LAYOUT : style;
}

/**
 * Icon for $B1's `icon` slot. The built-in layout always reserves space
 * for one, so leaving it empty just leaves a hole. Sent as a
 * self-contained data URI rather than a plugin-relative path — the latter
 * depends on the process CWD, which we don't control.
 */
const LCD_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144" width="144" height="144">' +
  '<rect x="22" y="30" width="100" height="66" rx="6" ry="6" fill="none" stroke="white" stroke-width="5"/>' +
  '<path d="M 14 107 L 130 107 L 138 117 L 6 117 Z" fill="none" stroke="white" stroke-width="5" stroke-linejoin="round"/>' +
  '<circle cx="72" cy="63" r="12" fill="white"/>' +
  '<g stroke="white" stroke-width="4.5" stroke-linecap="round">' +
  '<line x1="72" y1="41" x2="72" y2="48"/><line x1="84" y1="51" x2="88" y2="46"/>' +
  '<line x1="87" y1="63" x2="94" y2="63"/><line x1="84" y1="75" x2="88" y2="80"/>' +
  '<line x1="72" y1="78" x2="72" y2="85"/><line x1="60" y1="75" x2="56" y2="80"/>' +
  '<line x1="57" y1="63" x2="50" y2="63"/><line x1="60" y1="51" x2="56" y2="46"/>' +
  '</g></svg>';

const LCD_ICON_DATA_URI =
  'data:image/svg+xml;base64,' + Buffer.from(LCD_ICON_SVG).toString('base64');

type BrightnessSettings = {
  /** Stable identity key of the display this dial controls. */
  displayKey?: string;
  /** Press behavior, see Mode. */
  mode?: Mode;
  /** LCD layout for this dial, see LayoutStyle. */
  layoutStyle?: string;
  /**
   * Only used in 'locked' mode: when true, pressing the dial opens
   * macOS System Settings → Displays. When false (default), pressing
   * does nothing — safe against accidental presses.
   */
  pressOpensSettings?: boolean;
  nameColor?: string;
  valueColor?: string;
  hintColor?: string;
  [key: string]: string | boolean | undefined;
};

const DEFAULT_COLOR = '#FFFFFF';
// Fresh, never-configured dials default to cycling through every display
// rather than sitting on "nothing selected" — the user picks a specific
// monitor only if they want to pin one.
const DEFAULT_MODE: Mode = 'cycle';
const STEP_SIZE = 2;
// Normal polling cadence while all bound displays are connected.
const REFRESH_INTERVAL_MS = 10000;
// Fast cadence while any bound display is missing (e.g. the seconds
// right after wake while macOS re-enumerates external monitors) so
// "Reconnecting…" resolves quickly without user interaction.
const RECONNECT_POLL_MS = 2000;

type Colors = { nameColor: string; valueColor: string; hintColor: string };

const DEFAULT_COLORS: Colors = {
  nameColor: DEFAULT_COLOR,
  valueColor: DEFAULT_COLOR,
  hintColor: DEFAULT_COLOR,
};

// Module-level cache of all currently-connected displays. Shared across
// actions because the helper invocation is heavy and the data is the same
// for everyone.
let displays: Display[] = [];
// Self-rearming timeout (not setInterval): each tick picks its own delay —
// normal cadence when everything is connected, fast cadence while any
// bound display is missing so post-wake recovery is snappy.
let refreshTimer: ReturnType<typeof setTimeout> | undefined;
let visibleInstances = 0;
const colorsByAction = new Map<string, Colors>();
// Per-action assignment: which display's stableKey each dial controls.
// This is the core of the "one dial = one monitor" model — replaces the
// shared currentIndex from the cycle-based prototype.
const displayKeyByAction = new Map<string, string>();
// Per-action press behavior (locked vs cycle).
const modeByAction = new Map<string, Mode>();
// Per-action: in locked mode, should press open System Settings?
const pressOpensSettingsByAction = new Map<string, boolean>();
// Per-action LCD layout choice (issue #3).
const layoutStyleByAction = new Map<string, LayoutStyle>();
// Which layout we last pushed to each action, so setFeedbackLayout is
// only sent when it actually changes rather than on every repaint.
const appliedLayoutByAction = new Map<string, string>();

function layoutStyleFor(actionId: string): LayoutStyle {
  return layoutStyleByAction.get(actionId) ?? 'brightnesser';
}

function modeFor(actionId: string): Mode {
  return modeByAction.get(actionId) ?? DEFAULT_MODE;
}

function modeFromSettings(settings: BrightnessSettings): Mode {
  // Only an explicit 'locked' pins the dial; anything unset defaults to
  // cycle (see DEFAULT_MODE).
  return settings.mode === 'locked' ? 'locked' : 'cycle';
}

function pressOpensSettingsFor(actionId: string): boolean {
  return pressOpensSettingsByAction.get(actionId) ?? false;
}

function colorsFor(actionId: string): Colors {
  return colorsByAction.get(actionId) ?? DEFAULT_COLORS;
}

function colorsFromSettings(settings: BrightnessSettings): Colors {
  return {
    nameColor: settings.nameColor || DEFAULT_COLOR,
    valueColor: settings.valueColor || DEFAULT_COLOR,
    hintColor: settings.hintColor || DEFAULT_COLOR,
  };
}

function findDisplay(key: string | undefined): Display | undefined {
  if (!key) return undefined;
  return displays.find((d) => d.stableKey === key);
}

// Track when the cached displays array was last refreshed so we can detect
// staleness after macOS sleep — the periodic refreshTimer pauses while the
// system is asleep, so after wake the cached array can be hours old and
// the per-display `index` / `ddcIndex` may have shifted under us.
// 0 means no enumeration has completed yet.
let lastDisplaysRefresh = 0;
const STALENESS_MS = 5000;

// Enumeration is async (see display-manager) and can take seconds while a
// DDC monitor is slow to answer. Only one runs at a time; callers arriving
// while one is in flight share a single follow-up run, because the
// in-flight one may have started before whatever prompted them (wake,
// reconnect, a dial waking up after sleep).
let refreshInFlight: Promise<void> | undefined;
let refreshQueued: Promise<void> | undefined;

async function runRefresh(): Promise<void> {
  try {
    displays = await getDisplays();
    lastDisplaysRefresh = Date.now();
  } catch (e) {
    // getDisplays() reports failures as an empty list; this only keeps a
    // bug from becoming an unhandled rejection that kills the plugin.
    streamDeck.logger.error('Display refresh failed', e);
  }
}

function refreshDisplays(): Promise<void> {
  if (!refreshInFlight) {
    refreshInFlight = runRefresh().finally(() => {
      refreshInFlight = undefined;
    });
    return refreshInFlight;
  }
  if (!refreshQueued) {
    refreshQueued = refreshInFlight.then(() => {
      refreshQueued = undefined;
      return refreshDisplays();
    });
  }
  return refreshQueued;
}

/**
 * Refresh the displays cache if it hasn't been touched recently. Awaited at
 * the entry of every dial interaction so that the first user action after
 * a sleep/wake cycle re-resolves the helper-side indices before sending
 * any brightness command — avoiding the "adjusts the wrong monitor"
 * symptom Greenysmac hit in v1.1.0-rc.2.
 */
async function ensureFreshDisplays(): Promise<void> {
  if (Date.now() - lastDisplaysRefresh > STALENESS_MS) {
    // Join a refresh that is already on its way instead of queuing another
    // one, so a fast spin pays for a single enumeration. A queued run wins
    // over the in-flight one: if wake or reconnect queued it, the in-flight
    // run may still carry pre-wake indices.
    await (refreshQueued ?? refreshInFlight ?? refreshDisplays());
  }
}

function indexOfDisplay(key: string | undefined): number {
  if (!key) return -1;
  return displays.findIndex((d) => d.stableKey === key);
}

/**
 * Resolve this action's bound display key. NON-DESTRUCTIVE: an existing
 * binding survives even while its display is temporarily absent from the
 * cached list (macOS re-enumerates monitors for a few seconds during
 * wake — rc.3 overwrote bindings with displays[0] in that window, which
 * is why all dials showed "MacBook Display" until the user touched the
 * PI). Only actions that were never configured get defaulted to the
 * first available display.
 */
function ensureCurrentKey(actionId: string): string | undefined {
  const key = displayKeyByAction.get(actionId);
  if (key) return key;
  if (displays.length > 0) {
    const def = displays[0].stableKey;
    displayKeyByAction.set(actionId, def);
    return def;
  }
  return undefined;
}

/** True while any dial's bound display is missing from the cache. */
function anyBoundDisplayMissing(): boolean {
  for (const key of displayKeyByAction.values()) {
    if (indexOfDisplay(key) === -1) return true;
  }
  return false;
}

/**
 * What the dial currently has to say, independent of how it gets drawn,
 * so both layouts render from one source of truth.
 */
type DialState = {
  name: string;
  value: string;
  indicator: number;
  hint: string;
  /** True while the bound display is missing or nothing is connected. */
  degraded: boolean;
};

function dialStateFor(a: DialAction<BrightnessSettings>): DialState {
  const key = ensureCurrentKey(a.id);

  if (!key) {
    // Never configured AND nothing connected to default to.
    return {
      name: 'No Displays',
      value: '--',
      indicator: 0,
      hint: 'No monitors found',
      degraded: true,
    };
  }

  const display = findDisplay(key);
  if (!display) {
    // Bound display is temporarily absent (sleep/wake re-enumeration,
    // unplugged cable). Keep the binding and tell the user what's
    // happening — the fast reconnect poll restores this automatically
    // as soon as macOS reports the monitor again.
    const customNames = getDisplayNames();
    return {
      name: customNames[key] ?? 'Display',
      value: '--',
      indicator: 0,
      hint: 'Reconnecting…',
      degraded: true,
    };
  }

  const mode = modeFor(a.id);
  const idx = indexOfDisplay(key);
  const positionLabel =
    displays.length > 1 ? `${idx + 1}/${displays.length}` : '';
  let hint: string;
  if (mode === 'cycle' && displays.length > 1) {
    hint = `Press to switch ${positionLabel}`;
  } else if (mode === 'locked' && pressOpensSettingsFor(a.id)) {
    hint = 'Press for settings';
  } else {
    // Locked + no opt-in: press does nothing, no hint. Consistent for
    // every monitor type (no more "Press to identify" sometimes-flashes
    // that only worked for Apple displays).
    hint = '';
  }

  return {
    name: display.name,
    value: `${display.brightness}%`,
    indicator: display.brightness,
    hint,
    degraded: false,
  };
}

function emitFeedback(a: DialAction<BrightnessSettings>): void {
  const { nameColor, valueColor, hintColor } = colorsFor(a.id);
  const s = dialStateFor(a);

  if (layoutStyleFor(a.id) === 'brightnesser') {
    a.setFeedback({
      monitorName: { value: s.name, color: nameColor },
      brightnessValue: { value: s.value, color: valueColor },
      indicator: s.indicator,
      switchHint: { value: s.hint, color: hintColor },
    });
    return;
  }

  // $B1 has four fixed slots and no second text line. The hint is
  // dropped — except when it carries a degraded state ("Reconnecting…",
  // "No monitors found"), which takes over the title. Losing the monitor
  // name for those seconds beats the dial implying it still controls a
  // screen that is gone.
  a.setFeedback({
    title: { value: s.degraded ? s.hint : s.name, color: nameColor },
    icon: LCD_ICON_DATA_URI,
    value: { value: s.value, color: valueColor },
    indicator: s.indicator,
  });
}

/**
 * Repaint one dial, switching its LCD layout first if the style changed.
 * setFeedbackLayout is async and the new layout's items only exist once
 * it lands, so on a switch the paint waits for it; every later repaint
 * goes out directly.
 */
function updateFeedbackForAction(a: DialAction<BrightnessSettings>): void {
  // Nothing to say until the first enumeration lands — painting from the
  // empty cache would flash "No Displays" / "Reconnecting…" on every start.
  if (lastDisplaysRefresh === 0) return;

  const wanted = layoutPathFor(layoutStyleFor(a.id));
  if (appliedLayoutByAction.get(a.id) !== wanted) {
    appliedLayoutByAction.set(a.id, wanted);
    void a
      .setFeedbackLayout(wanted)
      .then(() => emitFeedback(a))
      .catch((e) => {
        // Forget the switch so the next repaint (at the latest the next
        // poll tick) retries, instead of painting into a layout that
        // never arrived and leaving the LCD blank.
        if (appliedLayoutByAction.get(a.id) === wanted) {
          appliedLayoutByAction.delete(a.id);
        }
        streamDeck.logger.error(`setFeedbackLayout(${wanted}) failed`, e);
      });
    return;
  }
  emitFeedback(a);
}

function updateAllFeedback(instance: BrightnessDial): void {
  for (const a of instance.actions) {
    if (a.isDial()) {
      updateFeedbackForAction(a);
    }
  }
}

@action({ UUID: 'com.corrugator.brightness.dial' })
export class BrightnessDial extends SingletonAction<BrightnessSettings> {
  constructor() {
    super();
    streamDeck.ui.onSendToPlugin((ev) => {
      this.handlePIMessage(ev.payload as unknown);
    });
    // Refresh immediately when macOS reports wake instead of waiting
    // for the next poll tick. External monitors may still take a few
    // seconds to re-enumerate after this fires — the adaptive fast
    // poll (scheduleRefresh) covers that tail until everything is back.
    streamDeck.system.onSystemDidWakeUp(() => this.refreshAndRepaint());
    // Same recovery for a Stream Deck that reconnects — e.g. a dock the
    // device shares with the external monitors being unplugged and plugged
    // back in (issue #4). This fires no sleep/wake event, so without this
    // the dial sat on a stale "Reconnecting…" state until the user
    // restarted the Stream Deck software. onWillAppear restarts the poll
    // loop on its own, but re-enumerating here (and re-arming the fast poll
    // when dials are already visible) covers the monitor re-enumeration
    // tail the same way the wake path does.
    streamDeck.devices.onDeviceDidConnect(() => this.refreshAndRepaint());
  }

  /** Public hook used by plugin.ts after global-settings updates. */
  refreshAllVisible(): void {
    void refreshDisplays()
      .then(() => updateAllFeedback(this))
      .catch((e) => streamDeck.logger.error('Repaint failed', e));
  }

  /**
   * Re-enumerate, repaint every dial, and re-arm the poll at the cadence
   * the fresh list calls for. Shared by the wake and reconnect paths.
   * Both can bring DDC monitors back, so a paused m1ddc gets a fresh try.
   */
  private refreshAndRepaint(): void {
    resetDdcBackoff();
    void refreshDisplays()
      .then(() => {
        updateAllFeedback(this);
        if (visibleInstances > 0) {
          this.scheduleRefresh();
        }
      })
      .catch((e) => streamDeck.logger.error('Repaint failed', e));
  }

  private handlePIMessage(payload: unknown): void {
    if (typeof payload !== 'object' || payload === null) return;
    const msg = payload as { event?: string; key?: string };

    if (msg.event === 'getDisplays') {
      const names = getDisplayNames();
      const list = displays.map((d) => ({
        key: d.stableKey,
        defaultName: d.defaultName,
        customName: names[d.stableKey] ?? '',
        method: d.method,
        canHighlight: d.cgDisplayID !== undefined,
      }));
      streamDeck.ui.sendToPropertyInspector({
        event: 'displays',
        displays: list,
      } as unknown as Parameters<typeof streamDeck.ui.sendToPropertyInspector>[0]);
      return;
    }

    if (msg.event === 'highlightDisplay' && typeof msg.key === 'string') {
      const target = displays.find((d) => d.stableKey === msg.key);
      if (target) {
        highlightDisplay(target, 1.5);
      }
      return;
    }
  }

  /**
   * Self-rearming refresh loop. Each tick refreshes the displays cache,
   * repaints every visible dial, then schedules the next tick — at the
   * fast cadence while any bound display is missing (post-wake recovery)
   * or the normal cadence otherwise. The next tick is only armed once the
   * refresh has finished, so a slow enumeration never piles up behind
   * itself.
   */
  private scheduleRefresh(): void {
    if (refreshTimer) {
      clearTimeout(refreshTimer);
    }
    const delay = anyBoundDisplayMissing()
      ? RECONNECT_POLL_MS
      : REFRESH_INTERVAL_MS;
    refreshTimer = setTimeout(() => {
      void refreshDisplays()
        .then(() => updateAllFeedback(this))
        .catch((e) => streamDeck.logger.error('Display poll failed', e))
        .finally(() => {
          if (visibleInstances > 0) {
            this.scheduleRefresh();
          } else {
            refreshTimer = undefined;
          }
        });
    }, delay);
  }

  override onWillAppear(ev: WillAppearEvent<BrightnessSettings>): void {
    colorsByAction.set(ev.action.id, colorsFromSettings(ev.payload.settings));
    modeByAction.set(ev.action.id, modeFromSettings(ev.payload.settings));
    pressOpensSettingsByAction.set(
      ev.action.id,
      !!ev.payload.settings.pressOpensSettings
    );
    layoutStyleByAction.set(
      ev.action.id,
      layoutStyleFromSettings(ev.payload.settings)
    );
    if (ev.payload.settings.displayKey) {
      displayKeyByAction.set(ev.action.id, ev.payload.settings.displayKey);
    }
    // Paint from the cache right away (instant when another dial already
    // loaded it), then again once a fresh enumeration lands. Several dials
    // appearing together share one enumeration.
    updateAllFeedback(this);
    void refreshDisplays()
      .then(() => updateAllFeedback(this))
      .catch((e) => streamDeck.logger.error('Repaint failed', e));

    visibleInstances++;
    if (!refreshTimer) {
      this.scheduleRefresh();
    }
  }

  override onWillDisappear(ev: WillDisappearEvent<BrightnessSettings>): void {
    colorsByAction.delete(ev.action.id);
    displayKeyByAction.delete(ev.action.id);
    modeByAction.delete(ev.action.id);
    pressOpensSettingsByAction.delete(ev.action.id);
    layoutStyleByAction.delete(ev.action.id);
    // Stream Deck may reset the LCD to the manifest layout while the dial
    // is gone; forgetting the applied one makes the next appear re-send it.
    appliedLayoutByAction.delete(ev.action.id);
    visibleInstances = Math.max(0, visibleInstances - 1);
    if (visibleInstances === 0 && refreshTimer) {
      clearTimeout(refreshTimer);
      refreshTimer = undefined;
    }
  }

  override onDidReceiveSettings(
    ev: DidReceiveSettingsEvent<BrightnessSettings>
  ): void {
    colorsByAction.set(ev.action.id, colorsFromSettings(ev.payload.settings));
    modeByAction.set(ev.action.id, modeFromSettings(ev.payload.settings));
    pressOpensSettingsByAction.set(
      ev.action.id,
      !!ev.payload.settings.pressOpensSettings
    );
    layoutStyleByAction.set(
      ev.action.id,
      layoutStyleFromSettings(ev.payload.settings)
    );
    if (ev.payload.settings.displayKey) {
      displayKeyByAction.set(ev.action.id, ev.payload.settings.displayKey);
    } else {
      displayKeyByAction.delete(ev.action.id);
    }
    if (ev.action.isDial()) {
      updateFeedbackForAction(ev.action);
    }
  }

  override async onDialDown(
    ev: DialDownEvent<BrightnessSettings>
  ): Promise<void> {
    // Force a fresh helper roundtrip if the cache has gone stale (e.g.
    // post-sleep). Otherwise display.index / ddcIndex may not match
    // what macOS currently expects, and the helper would adjust the
    // wrong monitor.
    await ensureFreshDisplays();
    if (displays.length === 0) {
      await refreshDisplays();
    }
    if (displays.length === 0) {
      updateFeedbackForAction(ev.action);
      return;
    }

    const mode = modeFor(ev.action.id);

    if (mode === 'locked') {
      // Locked default: press does nothing. Opt-in via PI to make
      // press open System Settings → Displays. Consistent regardless
      // of DisplayServices vs DDC/CI — the inconsistent "press to
      // identify" sometimes-feature is gone.
      if (pressOpensSettingsFor(ev.action.id)) {
        openDisplaySettings();
      }
      return;
    }

    // Cycle mode: advance THIS dial only — find current position,
    // advance by one, wrap around. Each dial has its own key in
    // displayKeyByAction so dial #1 doesn't drag dial #2 along.
    const currentKey = ensureCurrentKey(ev.action.id);
    const currentIdx = indexOfDisplay(currentKey);
    const nextIdx = (currentIdx + 1) % displays.length;
    const nextDisplay = displays[nextIdx];
    displayKeyByAction.set(ev.action.id, nextDisplay.stableKey);

    await refreshBrightness(nextDisplay);
    highlightDisplay(nextDisplay);
    updateFeedbackForAction(ev.action);

    // Persist so this dial restores to the same display next launch.
    await ev.action.setSettings({
      ...ev.payload.settings,
      displayKey: nextDisplay.stableKey,
    });
  }

  override async onDialRotate(
    ev: DialRotateEvent<BrightnessSettings>
  ): Promise<void> {
    // Same staleness check as onDialDown — the first rotate after a
    // sleep/wake must operate on a fresh helper roundtrip. Ticks arriving
    // while that refresh runs wait on the same one and apply in order.
    await ensureFreshDisplays();
    const key = ensureCurrentKey(ev.action.id);
    const display = findDisplay(key);
    if (!display) {
      updateFeedbackForAction(ev.action);
      return;
    }
    const { ticks } = ev.payload;
    const newBrightness = display.brightness + ticks * STEP_SIZE;
    setBrightness(display, newBrightness);
    updateFeedbackForAction(ev.action);
  }
}
