/** G-chords (DESIGN-SPEC §8): G then I, A, Q, T, F, M or P goes to a page. */
import { describe, expect, it } from "vitest";
import { createGoChord, GO_CHORD_MS, GO_KEYS } from "./go-keys";

const key = (k: string, over: Partial<KeyboardEvent> = {}) => ({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...over });

describe("G-chords", () => {
  it("go to Inbox, Autopilot, Queue, Tasks, Features, Milestones and Pages", () => {
    const expected = { i: "attention", a: "autopilot", q: "queue", t: "tree", f: "plan", m: "milestones", p: "pages" };
    expect(GO_KEYS).toEqual(expected);
    for (const [letter, view] of Object.entries(expected)) {
      const chord = createGoChord();
      expect(chord.press(key("g"), 0, false)).toEqual({ kind: "arm" });
      expect(chord.press(key(letter), 100, false)).toEqual({ kind: "go", view });
      // Upper case (Caps Lock) reads the same.
      chord.press(key("G"), 200, false);
      expect(chord.press(key(letter.toUpperCase()), 300, false)).toEqual({ kind: "go", view });
    }
  });

  it("leave a letter alone without a G first, and after the chord's moment has passed", () => {
    const chord = createGoChord();
    expect(chord.press(key("i"), 0, false)).toEqual({ kind: "pass" });
    chord.press(key("g"), 0, false);
    expect(chord.press(key("i"), GO_CHORD_MS + 1, false)).toEqual({ kind: "pass" });
  });

  it("disarm on any other key, which is passed on", () => {
    const chord = createGoChord();
    chord.press(key("g"), 0, false);
    expect(chord.press(key("x"), 10, false)).toEqual({ kind: "pass" });
    expect(chord.press(key("i"), 20, false)).toEqual({ kind: "pass" });
  });

  it("never fire while typing, with a surface open, with a modifier or with Shift", () => {
    const chord = createGoChord();
    expect(chord.press(key("g"), 0, true)).toEqual({ kind: "pass" });
    expect(chord.press(key("i"), 10, false)).toEqual({ kind: "pass" });
    expect(chord.press(key("g", { metaKey: true }), 20, false)).toEqual({ kind: "pass" });
    expect(chord.press(key("g", { shiftKey: true }), 30, false)).toEqual({ kind: "pass" });
    chord.press(key("g"), 40, false);
    expect(chord.press(key("i", { ctrlKey: true }), 50, false)).toEqual({ kind: "pass" });
    chord.press(key("g"), 60, false);
    expect(chord.press(key("i"), 70, true)).toEqual({ kind: "pass" });
  });
});
