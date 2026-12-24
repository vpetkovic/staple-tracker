/**
 * Opening Settings → Usage at one of its groups.
 *
 * The Usage page's status chips each name one thing that is managed in Settings → Usage: a
 * CLIProxyAPI hub, or the agents' hooks. That section is long, so a chip asks for its own group
 * and the section scrolls it into view once it has drawn (`TelemetrySection`).
 *
 * The ask is held here, not in the settings route: it is a scroll position, not a place the
 * address should remember. It is taken once and goes stale after a few seconds, so a later
 * opening of the section (the rail, the palette) starts at its top as usual.
 */
import { openSettings } from "@/lib/shell-events";
import { TELEMETRY_CATEGORY_ID } from "./telemetry-settings";

/** A group of the section, by the `data-testid` it already carries. */
export type TelemetryAnchor = "telemetry-hooks" | "telemetry-proxies" | "telemetry-glance";

const FRESH_MS = 5_000;

let pending: { anchor: TelemetryAnchor; at: number } | null = null;

/** Open Settings → Usage, at `anchor` when one is given. */
export function openUsageSettings(anchor?: TelemetryAnchor): void {
  pending = anchor ? { anchor, at: Date.now() } : null;
  openSettings({ section: TELEMETRY_CATEGORY_ID });
}

/** The group asked for by the opening that is drawing now, once; null when none was (or it went stale). */
export function takeTelemetryAnchor(now: number = Date.now()): TelemetryAnchor | null {
  const held = pending;
  pending = null;
  return held !== null && now - held.at < FRESH_MS ? held.anchor : null;
}
