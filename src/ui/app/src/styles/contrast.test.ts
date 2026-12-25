/** Measure the colours the token sheets put on each surface in both themes. */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (name: string) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
const geist = read("./geist-tokens.css");
const sheets = [read("./theme-tokens.css"), geist, read("./system-tokens.css")].join("\n");

// :root and .dark have equal specificity on <html>. Keep the last declaration in import
// order, then resolve aliases so a shared status hue follows its mode-specific scale.
function rootTokens(dark: boolean) {
  const blocks = [...sheets.matchAll(/^(:root|\.dark)\s*\{([^}]*)\}/gm)];
  return blocks.filter((m) => dark || m[1] === ":root").map((m) => m[2]).join("\n");
}
const lightRoot = rootTokens(false);
const darkRoot = rootTokens(true);

function token(name: string, sheet: string) {
  const matches = sheet.matchAll(new RegExp("^\\s*" + name + ":\\s*([^;]+);", "gm"));
  return [...matches].at(-1)?.[1]?.trim() ?? "";
}

function hexOf(name: string, sheet: string = lightRoot): string {
  const raw = token(name, sheet);
  const ref = /^var\((--[\w-]+)\)$/.exec(raw)?.[1];
  if (ref) return hexOf(ref, sheet);
  expect(raw, name).toMatch(/^#[0-9a-f]{6}$/i);
  return raw;
}
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const lum = (c: number[]) => {
  const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
};
const ratio = (fg: number[], bg: number[]) => {
  const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
  return (a! + 0.05) / (b! + 0.05);
};
const over = (fg: number[], bg: number[], alpha: number) => fg.map((v, i) => v * alpha + bg[i]! * (1 - alpha));

const WHITE = rgb("#ffffff");
const SIDEBAR = rgb(hexOf("--sidebar"));
const SUNKEN = rgb("#f6f6f6"); // --surface-sunken on a white card

describe("light-mode text contrast", () => {
  it("tertiary text (rail labels, counts, the find field's placeholder) is AA on the rail, a sunken field and a card", () => {
    const tertiary = rgb(hexOf("--text-tertiary"));
    for (const bg of [WHITE, SIDEBAR, SUNKEN]) expect(ratio(tertiary, bg)).toBeGreaterThanOrEqual(4.5);
  });

  it("muted text is AA solid, and still AA where it is drawn at 80% (hints)", () => {
    const muted = rgb(hexOf("--muted-foreground"));
    for (const bg of [WHITE, SIDEBAR]) expect(ratio(muted, bg)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(over(muted, WHITE, 0.8), WHITE)).toBeGreaterThanOrEqual(4.5);
  });
});

const CARD = rgb(hexOf("--card", darkRoot));
const RAIL = rgb(hexOf("--sidebar", darkRoot));
const whiteAlpha = (name: string) => {
  const alpha = /^rgb\(255 255 255 \/ ([0-9.]+)\)$/.exec(token(name, darkRoot))?.[1];
  expect(alpha, name).toBeDefined();
  return Number(alpha);
};
const SELECTED = over(WHITE, CARD, whiteAlpha("--surface-selected"));

describe("dark-mode text contrast", () => {
  it("keeps the canvas, rail, wells, inputs and stage black beneath cards and overlays", () => {
    for (const name of ["--background", "--surface-canvas", "--sidebar", "--surface-sunken", "--field", "--surface-stage"]) {
      expect(hexOf(name, darkRoot), name).toBe("#000000");
    }
    expect(hexOf("--surface-raised", darkRoot)).toBe("#0a0a0a");
    expect(hexOf("--surface-overlay", darkRoot)).toBe("#141414");
    expect(hexOf("--foreground", darkRoot)).toBe("#ededed");
  });

  it("keeps text AA on cards, the rail and selected rows, including muted hints at 80% on cards", () => {
    const muted = rgb(hexOf("--muted-foreground", darkRoot));
    const tertiary = rgb(hexOf("--text-tertiary", darkRoot));
    for (const bg of [CARD, RAIL, SELECTED]) {
      expect(ratio(rgb(hexOf("--foreground", darkRoot)), bg)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(muted, bg)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(tertiary, bg)).toBeGreaterThanOrEqual(4.5);
    }
    expect(ratio(over(muted, CARD, 0.8), CARD)).toBeGreaterThanOrEqual(4.5);
  });
});

for (const [mode, sheet, surfaces] of [
  ["light", lightRoot, [WHITE, SIDEBAR]],
  ["dark", darkRoot, [CARD, RAIL, SELECTED]],
] as const) {
  describe(mode + " status and analytics contrast", () => {
    const colour = (name: string) => rgb(hexOf(name, sheet));

    it("keeps bare status icons at 3:1 or better", () => {
      for (const status of ["backlog", "todo", "in_progress", "in_review", "done", "blocked", "cancelled", "in_queue"]) {
        const icon = colour("--status-task-icon-" + status);
        for (const surface of surfaces) expect(ratio(icon, surface), status).toBeGreaterThanOrEqual(3);
      }
    });

    it("keeps shipped and checkpoint checks legible on both done greens", () => {
      for (const fill of ["--status-task-icon-done", "--status-task-done"]) {
        expect(ratio(colour("--primary-foreground"), colour(fill)), fill).toBeGreaterThanOrEqual(3);
      }
    });

    it("keeps plain-language text AA on its tint and chart marks distinct on cards", () => {
      for (const tone of ["--plain-ok", "--plain-tight", "--plain-risk", "--plain-unknown"]) {
        expect(ratio(colour(tone + "-fg"), colour(tone + "-bg")), tone).toBeGreaterThanOrEqual(4.5);
      }
      for (const mark of ["--viz-likely", "--viz-wide-edge", "--viz-track-edge", "--viz-marker"]) {
        expect(ratio(colour(mark), colour("--card")), mark).toBeGreaterThanOrEqual(3);
      }
    });
  });
}

describe("plan flag contrast", () => {
  const hues = { late: "--ds-red-700", todo: "--ds-amber-700", you: "--ds-blue-700" };
  for (const dark of [false, true]) {
    it(`late, not started and needs you are AA on their own tint in ${dark ? "dark" : "light"} mode`, () => {
      const sheet = dark ? darkRoot : lightRoot;
      const surfaces = dark ? [CARD, rgb(hexOf("--surface-sunken", sheet))] : [WHITE, SUNKEN];
      for (const [tone, hue] of Object.entries(hues)) {
        const tint = rgb(hexOf(hue, sheet));
        const text = rgb(hexOf("--flag-" + tone, sheet));
        for (const surface of surfaces) {
          expect(ratio(text, over(tint, surface, tone === "todo" ? 0.16 : 0.12)), `${tone} on ${surface}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
  }
});

describe("dark-mode switch contrast", () => {
  it("the off thumb clears 3:1 against its track on the card and the page", () => {
    const thumb = rgb(hexOf("--ds-gray-800", darkRoot));
    for (const under of [CARD, RAIL]) {
      const track = over(WHITE, under, whiteAlpha("--surface-active"));
      expect(ratio(thumb, track)).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("dark-mode overlay surfaces", () => {
  const SCOPE = /^\.dark\s+:is\(\.bg-popover,\s*\.bg-surface-overlay\)\s*\{([^}]*)\}/m;
  const overlayScope = SCOPE.exec(geist)?.[1] ?? "";
  const NESTED = /^\.dark\s+:is\(\.bg-popover,\s*\.bg-surface-overlay\)\s+:is\(\.bg-card,\s*\.bg-surface-raised\)\s*\{([^}]*)\}/m;
  const nestedScope = NESTED.exec(geist)?.[1] ?? "";
  // A token's value inside the scope, resolved against the dark ramp.
  const overlayTokens = `${darkRoot}\n${overlayScope}`;
  const scoped = (name: string) => rgb(hexOf(name, overlayTokens));
  // Minimum separation between adjacent neutral fills, independent of text contrast.
  const STEP = 1.08;
  const lighter = (a: number[], b: number[]) => lum(a) > lum(b);

  it("is a dark-only rule on both overlay fills", () => {
    expect(overlayScope, "the .dark :is(.bg-popover, .bg-surface-overlay) rule").not.toBe("");
    expect(geist).not.toMatch(/^:is\(\.bg-popover,\s*\.bg-surface-overlay\)/m);
  });

  it("strengthens the neutral fills and borders inside an overlay", () => {
    for (const name of ["--accent", "--muted", "--secondary", "--border", "--border-strong", "--input"]) {
      expect(lighter(scoped(name), rgb(hexOf(name, darkRoot))), name).toBe(true);
    }
  });

  it("puts the highlight, the disabled fill and the secondary fill one step above the overlay", () => {
    const overlay = rgb(hexOf("--popover", darkRoot));
    for (const name of ["--accent", "--muted", "--secondary"]) {
      const fill = scoped(name);
      expect(lighter(fill, overlay), `${name} above the overlay`).toBe(true);
      expect(ratio(fill, overlay), name).toBeGreaterThanOrEqual(STEP);
    }
  });

  it("puts the segmented track one step below the overlay and keeps the thumb above the track", () => {
    const overlay = rgb(hexOf("--popover", darkRoot));
    const track = scoped("--segment-track");
    const thumb = scoped("--segment-thumb");
    expect(lighter(overlay, track), "track below the overlay").toBe(true);
    expect(ratio(track, overlay)).toBeGreaterThanOrEqual(STEP);
    expect(lighter(thumb, track), "thumb above the track").toBe(true);
    expect(ratio(thumb, track)).toBeGreaterThanOrEqual(STEP);
  });

  it("gives a raised surface inside an overlay the page values back", () => {
    expect(nestedScope, "the nested raised-surface rule").not.toBe("");
    for (const name of ["--accent", "--muted", "--secondary", "--segment-track", "--segment-thumb", "--border", "--border-strong", "--input"]) {
      expect(hexOf(name, `${overlayTokens}\n${nestedScope}`), name).toBe(hexOf(name, darkRoot));
    }
  });

  it("disabled filled button text stays legible on the scoped fill", () => {
    const fill = scoped("--muted");
    expect(ratio(rgb(hexOf("--text-tertiary", darkRoot)), fill)).toBeGreaterThanOrEqual(3);
  });

  it("light mode needs no scope: its neutrals already sit apart from the white overlay", () => {
    const overlay = rgb(hexOf("--popover"));
    for (const name of ["--accent", "--muted", "--secondary", "--segment-track"]) {
      const fill = rgb(hexOf(name));
      expect(lighter(overlay, fill), name).toBe(true);
      expect(ratio(fill, overlay), name).toBeGreaterThanOrEqual(STEP);
    }
    expect(lighter(rgb(hexOf("--segment-thumb")), rgb(hexOf("--segment-track")))).toBe(true);
  });
});

/**
 * The scope matches the overlay fill by its utility class, so an overlay painted any other way
 * (an arbitrary `bg-[var(--popover)]` or `bg-(--popover)`, an opacity modifier, a raw `#141414`,
 * an inline style) would escape it and miss its local neutrals. Every overlay in the app paints with one of
 * the two classes. Comments are stripped first, so a class named in a comment proves nothing.
 */
describe("overlay fills stay inside the scope", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => /\.(tsx?|css)$/.test(f) && !/\.test\.tsx?$/.test(f));
  // Block comments, and lines that are only a line comment or a JSDoc continuation.
  const code = (f: string) =>
    readFileSync(join(root, f), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*(?:\/\/|\*).*$/gm, "");
  const SCOPED = /(?<![\w:-])bg-(?:popover|surface-overlay)(?![\w/-])/;
  const OVERLAY = "(?:popover|surface-overlay|ds-gray-100)";
  const escaping = new RegExp(
    [
      `bg-\\[var\\(--(?:color-)?${OVERLAY}\\)\\]`, // bg-[var(--popover)]
      `bg-\\((?:color:)?--(?:color-)?${OVERLAY}\\)`, // bg-(--popover)
      `bg-(?:popover|surface-overlay)\\/[\\d[(]`, // bg-popover/95
      `bg-\\[#141414\\]`, // the raw value
      `background(?:-color)?:\\s*var\\(--${OVERLAY}\\)`, // CSS
      `background(?:Color)?:\\s*["'\`]var\\(--${OVERLAY}\\)`, // a JSX style object
    ].join("|"),
  );

  it("the escape pattern catches every escaping form and spares the scoped classes", () => {
    for (const form of ["bg-[var(--popover)]", "bg-(--popover)", "bg-(--surface-overlay)", "bg-(color:--popover)", "bg-popover/95", "bg-[#141414]", "background-color: var(--popover)", 'backgroundColor: "var(--surface-overlay)"', "bg-[var(--ds-gray-100)]"]) {
      expect(form, form).toMatch(escaping);
    }
    for (const form of ["bg-popover", "bg-surface-overlay", "hover:bg-popover text-popover-foreground"]) {
      expect(form, form).not.toMatch(escaping);
    }
  });

  it("no source paints an overlay with an escaping form of the overlay fill", () => {
    const offenders = files.filter((f) => !f.startsWith("styles/") && escaping.test(code(f)));
    expect(offenders).toEqual([]);
  });

  it("every overlay paints with a scoped class, outside its comments", () => {
    const overlays = ["components/ui/command.tsx", "components/ui/popover.tsx", "components/ui/dropdown-menu.tsx", "components/ui/select.tsx", "components/ui/dialog.tsx", "components/nav/BottomSheet.tsx", "settings/SettingsDialog.tsx", "settings/form/ConfirmDialog.tsx", "components/command-palette/CommandPalette.tsx", "components/join/JoinRequestToast.tsx", "components/join/LinkJoinMount.tsx", "components/analytics/chart-parts.tsx", "components/flows/FlowModal.tsx", "views/flows/VersionsSheet.tsx"];
    for (const file of overlays) expect(code(file), file).toMatch(SCOPED);
    // Anything that renders a Radix overlay primitive directly is one of them, or the detail panel
    // and the phone's flow settings: a card-coloured panel and a whole screen, not an overlay surface.
    const NOT_OVERLAY = ["detail/IssueDetailMount.tsx", "views/flows/edit/Outline.tsx"];
    const primitive = /\b(?:DialogPrimitive|PopoverPrimitive|SelectPrimitive|DropdownMenuPrimitive)\.(?:Sub)?Content\b/;
    const direct = files.filter((f) => /\.tsx$/.test(f) && primitive.test(code(f)) && !NOT_OVERLAY.includes(f));
    expect(direct.filter((f) => !overlays.includes(f))).toEqual([]);
  });
});
