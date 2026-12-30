/**
 * G-CHORDS — `G` then a letter goes to a page (DESIGN-SPEC §8), Pages in either layout, the rest in the unified workflow:
 *
 *   G I  Inbox     G A  Autopilot     G Q  Queue
 *   G T  Tasks     G F  Features      G M  Milestones     G P  Pages
 *
 * A bare `G` arms the chord for a moment; the next key either completes it or disarms it and is
 * left alone. Never while typing, never with a dialog, menu or popover open, never with a
 * modifier (Cmd+G is the browser's). Pure: App.tsx owns the listener and the navigation.
 */
import type { ViewName } from "./session";

/** The second key of each chord, and the page it opens. */
export const GO_KEYS: Readonly<Record<string, ViewName>> = {
  i: "attention",
  a: "autopilot",
  q: "queue",
  t: "tree",
  f: "plan",
  m: "milestones",
  p: "pages",
};

/** How long a bare G waits for its second key. */
export const GO_CHORD_MS = 1500;

export type GoKey = { kind: "arm" } | { kind: "go"; view: ViewName } | { kind: "pass" };

export interface GoChord {
  /** One key going down: arm on G, go on a chord's second key, else pass it on (and disarm). */
  press(event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">, now: number, blocked: boolean): GoKey;
}

export function createGoChord(windowMs: number = GO_CHORD_MS): GoChord {
  let armedAt: number | null = null;
  return {
    press(event, now, blocked) {
      const armed = armedAt !== null && now - armedAt <= windowMs;
      armedAt = null;
      if (blocked || event.metaKey || event.ctrlKey || event.altKey) return { kind: "pass" };
      const key = event.key.toLowerCase();
      if (armed && !event.shiftKey && Object.prototype.hasOwnProperty.call(GO_KEYS, key)) return { kind: "go", view: GO_KEYS[key]! };
      if (key === "g" && !event.shiftKey) {
        armedAt = now;
        return { kind: "arm" };
      }
      return { kind: "pass" };
    },
  };
}
