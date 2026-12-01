/**
 * ONE EMPTY STATE IN THE WEB UI: `EmptyState` in components/plain/States.tsx.
 *
 * Every page, drawer, pane and popover with nothing in it draws that component, so an empty
 * page looks and reads the same wherever it is. A second definition, or markup that claims to
 * be one (`data-slot="empty-state"`) without being it, is how pages drifted apart before:
 * each had its own layout, sizes and words. The one deliberate exception is Settings' form
 * slot (settings/page/blocks.tsx), which is a dashed placeholder on a form's left edge and
 * not a page's empty state.
 *
 * Read from the source rather than rendered: the rule is about what the code defines.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const APP = join(import.meta.dirname, "..", "src", "ui", "app", "src");

/** The shared component, and the one exception. Paths are relative to the app's `src`. */
const ALLOWED = new Set(["components/plain/States.tsx", "settings/page/blocks.tsx"]);

/**
 * Still defining its own, and being moved onto the shared one by work in flight. Each entry is
 * checked to still need its place: drop it once its file no longer defines one.
 */
const PENDING = new Set(["detail/parts/layout.tsx"]);

const DEFINES = /\b(?:function|const|let|class)\s+EmptyState\b/;
const CLAIMS = /data-slot=\{?["']empty-state["']/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const files = sources(APP).map((path) => ({ name: relative(APP, path).split(sep).join("/"), text: readFileSync(path, "utf8") }));

describe("the web UI has one empty state", () => {
  it("is defined only in components/plain/States.tsx (and Settings' form slot)", () => {
    const others = files.filter((file) => DEFINES.test(file.text) && !ALLOWED.has(file.name) && !PENDING.has(file.name)).map((file) => file.name);
    expect(others).toEqual([]);
  });

  it("is the only markup that says it is one", () => {
    const others = files.filter((file) => CLAIMS.test(file.text) && file.name !== "components/plain/States.tsx").map((file) => file.name);
    expect(others).toEqual([]);
  });

  it("lists as pending only files that still define their own", () => {
    const stale = [...PENDING].filter((name) => !files.some((file) => file.name === name && DEFINES.test(file.text)));
    expect(stale).toEqual([]);
  });
});
