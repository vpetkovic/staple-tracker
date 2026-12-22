/**
 * One typing guard for every shortcut. `isTyping` cannot be exercised here — there is
 * no DOM and it answers false where `HTMLElement` is undefined — so what is pinned is
 * the thing that CAN drift: that each surface with a keyboard shortcut reads its
 * answer from lib/keyboard.ts and keeps no copy of the tag-name test of its own. A copy
 * is how the detail panel once decided a SELECT was not a field while the create
 * shortcut decided it was.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { insideKeyOwningWidget, KEY_OWNING_WIDGETS, shouldIgnoreDetailShortcut, type ShortcutEvent } from "./keyboard";

const source = (relative: string) =>
  readFileSync(fileURLToPath(new URL(`../${relative}`, import.meta.url)), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

const SURFACES = ["components/AppShell.tsx", "components/CreateIssueMount.tsx", "detail/use-detail-frame.ts"];

describe("the typing guard", () => {
  for (const relative of SURFACES) {
    it(`${relative} reads isTyping from lib/keyboard and keeps no copy`, () => {
      const text = source(relative);
      expect(text).toMatch(/import \{[^}]*\bisTyping\b[^}]*\} from "@\/lib\/keyboard"/);
      expect(text).not.toMatch(/tagName === "INPUT"/);
      expect(text).not.toMatch(/isContentEditable/);
    });
  }
});

/**
 * A stub element: `closest` answers from the selectors the element sits inside. Enough for the
 * predicate, which asks nothing else of a target.
 */
function inside(...owners: Array<{ matches: string; element?: unknown }>): EventTarget {
  const target = {
    closest(selector: string) {
      const hit = owners.find((owner) => selector === owner.matches);
      return hit ? (hit.element ?? target) : null;
    },
  };
  return target as unknown as EventTarget;
}

const DIALOG = "[role='dialog'], [role='alertdialog']";
const key = (over: Partial<ShortcutEvent> = {}): ShortcutEvent => ({ defaultPrevented: false, target: null, ...over });

describe("the detail-shortcut predicate", () => {
  const frame = { name: "the drawer" };
  const inDrawer = inside({ matches: DIALOG, element: frame });

  it("leaves a plain key in the frame to the frame", () => {
    expect(shouldIgnoreDetailShortcut(key({ target: inDrawer }), { frame, surfaceOpen: () => false })).toBe(false);
    // The record page has no frame element: any key not claimed elsewhere is its own.
    expect(shouldIgnoreDetailShortcut(key({ target: inside() }), { surfaceOpen: () => false })).toBe(false);
  });

  it("ignores a key an inner handler used, or one an input method is composing", () => {
    expect(shouldIgnoreDetailShortcut(key({ target: inDrawer, defaultPrevented: true }), { frame, surfaceOpen: () => false })).toBe(true);
    expect(shouldIgnoreDetailShortcut(key({ target: inDrawer, isComposing: true }), { frame, surfaceOpen: () => false })).toBe(true);
    expect(shouldIgnoreDetailShortcut(key({ target: inDrawer, keyCode: 229 }), { frame, surfaceOpen: () => false })).toBe(true);
  });

  it("leaves keys pressed in the full-screen graph or on the canvas to the graph (F4, F13)", () => {
    const canvas = inside({ matches: KEY_OWNING_WIDGETS }, { matches: DIALOG, element: frame });
    expect(insideKeyOwningWidget(canvas)).toBe(true);
    expect(shouldIgnoreDetailShortcut(key({ target: canvas }), { frame, surfaceOpen: () => false })).toBe(true);
    expect(shouldIgnoreDetailShortcut(key({ target: canvas }), { surfaceOpen: () => false })).toBe(true);
    expect(KEY_OWNING_WIDGETS).toContain("[data-graph-fullscreen]");
    expect(KEY_OWNING_WIDGETS).toContain("[role='application']");
  });

  it("leaves a key from a nested dialog to that dialog, even when React bubbles it here", () => {
    const nested = inside({ matches: DIALOG, element: { name: "the graph's drawer" } });
    expect(shouldIgnoreDetailShortcut(key({ target: nested }), { frame, surfaceOpen: () => false })).toBe(true);
    // A portalled menu item sits in no dialog at all.
    expect(shouldIgnoreDetailShortcut(key({ target: inside() }), { frame, surfaceOpen: () => false })).toBe(true);
  });

  it("ignores every key while a menu, select, popover or nested dialog is open", () => {
    expect(shouldIgnoreDetailShortcut(key({ target: inDrawer }), { frame, surfaceOpen: () => true })).toBe(true);
  });
});

describe("every detail frame asks the shared predicate", () => {
  it("the drawer's frame and the record page's keys read it from lib/keyboard", () => {
    for (const relative of ["detail/use-detail-frame.ts", "detail/record/use-record-page.ts"]) {
      expect(source(relative)).toMatch(/import \{[^}]*\bshouldIgnoreDetailShortcut\b[^}]*\} from "@\/lib\/keyboard"/);
    }
  });

  it("both hosts of the panel take their frame from useDetailFrame", () => {
    for (const relative of ["detail/IssueDetailMount.tsx", "views/graph/GraphFullscreen.tsx"]) {
      const text = source(relative);
      expect(text).toMatch(/useDetailFrame\(/);
      expect(text).toContain("onKeyDown={frame.onKeyDown}");
    }
  });
});
