/**
 * The text tiers clear WCAG AA (4.5:1) on every light surface the desk shell puts them on —
 * computed from the token sheets themselves, so a value edit that drops below AA fails here.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const geist = readFileSync(fileURLToPath(new URL("./geist-tokens.css", import.meta.url)), "utf8");
// Every `.dark … { … }` rule removed (the theme blocks and the dark overlay scope): what is left
// is the light theme.
const lightRoot = geist.replace(/^\.dark[^{\n]*\{[^}]*\}/gm, "");

// And only the `.dark { … }` blocks: what dark mode overrides.
const darkRoot = [...geist.matchAll(/^\.dark\s*\{([^}]*)\}/gm)].map((m) => m[1]).join("\n");

function hexOf(name: string, sheet: string = lightRoot): string {
  const scale = (key: string) => new RegExp(`${key}:\\s*(#[0-9a-f]{6})`, "i").exec(sheet)?.[1];
  const raw = new RegExp(`\\n\\s*${name}:\\s*([^;]+);`).exec(sheet)?.[1]?.trim() ?? "";
  const ref = /var\((--[a-z0-9-]+)\)/.exec(raw)?.[1];
  const hex = ref ? scale(ref) : raw;
  expect(hex, name).toMatch(/^#[0-9a-f]{6}$/i);
  return hex!;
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
const SIDEBAR = rgb("#f2f2f2"); // --ds-gray-100, the rail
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

describe("dark-mode text contrast", () => {
  const CARD = rgb("#1f1f1f"); // --ds-gray-200, the dark card
  const RAIL = rgb("#1a1a1a"); // --ds-gray-100, the dark rail

  it("dark mode says its own muted and tertiary text, AA on the card and the rail, muted AA at 80%", () => {
    const muted = rgb(hexOf("--muted-foreground", darkRoot));
    const tertiary = rgb(hexOf("--text-tertiary", darkRoot));
    for (const bg of [CARD, RAIL]) {
      expect(ratio(muted, bg)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(tertiary, bg)).toBeGreaterThanOrEqual(4.5);
    }
    expect(ratio(over(muted, CARD, 0.8), CARD)).toBeGreaterThanOrEqual(4.5);
  });
});

/**
 * The plan's flags: text in a hue on a tag tinted with that hue at 12% (16% for the amber),
 * over a card or a sunken surface, in both themes. The text tokens live in system-tokens.css.
 */
describe("plan flag contrast", () => {
  const system = readFileSync(fileURLToPath(new URL("./system-tokens.css", import.meta.url)), "utf8");
  const systemLight = system.replace(/^\.dark\s*\{[^}]*\}/gm, "");
  const systemDark = [...system.matchAll(/^\.dark\s*\{([^}]*)\}/gm)].map((m) => m[1]).join("\n");
  // A flag token is a hex, or a Geist scale step resolved in the same theme.
  const flag = (name: string, dark: boolean) => {
    const raw = new RegExp(`${name}:\\s*([^;]+);`).exec(dark ? systemDark : systemLight)?.[1]?.trim() ?? "";
    const ref = /var\((--[a-z0-9-]+)\)/.exec(raw)?.[1];
    return rgb(ref ? hexOf(ref, dark ? darkRoot : lightRoot) : raw);
  };
  const themes = [
    { dark: false, surfaces: [WHITE, SUNKEN], hues: { late: "--ds-red-700", todo: "--ds-amber-700", you: "--ds-blue-700" } },
    // The dark card, and the sunken well 18% black over it.
    { dark: true, surfaces: [rgb("#1f1f1f"), rgb("#191919")], hues: { late: "--ds-red-700", todo: "--ds-amber-700", you: "--ds-blue-700" } },
  ] as const;

  for (const theme of themes) {
    it(`late, not started and needs you are AA on their own tint in ${theme.dark ? "dark" : "light"} mode`, () => {
      for (const [tone, hue] of Object.entries(theme.hues)) {
        const tint = rgb(hexOf(hue, theme.dark ? darkRoot : lightRoot));
        const text = flag(`--flag-${tone}`, theme.dark);
        for (const surface of theme.surfaces) {
          expect(ratio(text, over(tint, surface, tone === "todo" ? 0.16 : 0.12)), `${tone} on ${surface}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
  }
});

/**
 * The Settings switch's off state in dark mode: its thumb is `--ds-gray-800` on a track of
 * `--surface-active` (14% white) over the card and the page. The page's own background, the
 * thumb before, was darker than its track (1.6:1); a page that is mostly switches needs the
 * thumb to read against it, at 3:1 for a control's state.
 */
describe("dark-mode switch contrast", () => {
  const alphaOf = (name: string) => {
    const raw = new RegExp(`\\n\\s*${name}:\\s*rgb\\(255 255 255 / ([0-9.]+)\\);`).exec(darkRoot)?.[1];
    expect(raw, name).toBeDefined();
    return Number(raw);
  };
  it("the off thumb clears 3:1 against its track on the card and the page, and the old one did not", () => {
    const thumb = rgb(hexOf("--ds-gray-800", darkRoot));
    const active = alphaOf("--surface-active");
    for (const under of [rgb(hexOf("--ds-gray-200", darkRoot)), rgb(hexOf("--ds-gray-100", darkRoot))]) {
      const track = over(WHITE, under, active);
      expect(ratio(thumb, track)).toBeGreaterThanOrEqual(3);
      // The page background the thumb used to be.
      expect(ratio(rgb(hexOf("--ds-gray-100", darkRoot)), track)).toBeLessThan(3);
    }
  });
});

/**
 * Overlay surfaces in dark mode. The menus, popovers, dialogs and sheets are gray-300 (#262626),
 * which is also the value of the neutrals the primitives fill with: `--accent` (a cmdk row's
 * keyboard highlight), `--muted` (a disabled filled button), `--secondary` and `--segment-track`.
 * Unscoped, each of those fills is the overlay itself and disappears. The dark overlay scope gives
 * them their own values: the fills one ramp step above the overlay, the track one step below it,
 * so the segmented control's thumb still sits above its track.
 */
describe("dark-mode overlay surfaces", () => {
  const SCOPE = /^\.dark\s+:is\(\.bg-popover,\s*\.bg-surface-overlay\)\s*\{([^}]*)\}/m;
  const overlayScope = SCOPE.exec(geist)?.[1] ?? "";
  const NESTED = /^\.dark\s+:is\(\.bg-popover,\s*\.bg-surface-overlay\)\s+:is\(\.bg-card,\s*\.bg-surface-raised\)\s*\{([^}]*)\}/m;
  const nestedScope = NESTED.exec(geist)?.[1] ?? "";
  // A token's value inside the scope, resolved against the dark ramp.
  const scoped = (name: string, block: string = overlayScope) => rgb(hexOf(name, `\n${block}\n${darkRoot}`));
  // One step on the dark ramp near the overlay: #1f1f1f to #262626 is 1.09:1. Equal colours are 1:1.
  const STEP = 1.08;
  const lighter = (a: number[], b: number[]) => lum(a) > lum(b);

  it("is a dark-only rule on both overlay fills", () => {
    expect(overlayScope, "the .dark :is(.bg-popover, .bg-surface-overlay) rule").not.toBe("");
    expect(lightRoot).not.toMatch(/bg-surface-overlay\)\s*\{/);
  });

  it("collides without the scope: the dark neutrals equal the overlay", () => {
    const overlay = hexOf("--popover", darkRoot);
    for (const name of ["--accent", "--muted", "--secondary", "--segment-track"]) {
      expect(hexOf(name, darkRoot), name).toBe(overlay);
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
    for (const name of ["--accent", "--muted", "--secondary", "--segment-track"]) {
      expect(hexOf(name, `\n${nestedScope}\n${darkRoot}`), name).toBe(hexOf(name, darkRoot));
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
 * (an arbitrary `bg-[var(--popover)]` or `bg-(--popover)`, an opacity modifier, a raw `#262626`,
 * an inline style) would escape it and collide again. Every overlay in the app paints with one of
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
  const OVERLAY = "(?:popover|surface-overlay|ds-gray-300)";
  const escaping = new RegExp(
    [
      `bg-\\[var\\(--(?:color-)?${OVERLAY}\\)\\]`, // bg-[var(--popover)]
      `bg-\\((?:color:)?--(?:color-)?${OVERLAY}\\)`, // bg-(--popover)
      `bg-(?:popover|surface-overlay)\\/[\\d[(]`, // bg-popover/95
      `bg-\\[#262626\\]`, // the raw value
      `background(?:-color)?:\\s*var\\(--${OVERLAY}\\)`, // CSS
      `background(?:Color)?:\\s*["'\`]var\\(--${OVERLAY}\\)`, // a JSX style object
    ].join("|"),
  );

  it("the escape pattern catches every escaping form and spares the scoped classes", () => {
    for (const form of ["bg-[var(--popover)]", "bg-(--popover)", "bg-(--surface-overlay)", "bg-(color:--popover)", "bg-popover/95", "bg-[#262626]", "background-color: var(--popover)", 'backgroundColor: "var(--surface-overlay)"', "bg-[var(--ds-gray-300)]"]) {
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
    const overlays = ["components/ui/command.tsx", "components/ui/popover.tsx", "components/ui/dropdown-menu.tsx", "components/ui/select.tsx", "components/ui/dialog.tsx", "components/nav/BottomSheet.tsx", "settings/SettingsDialog.tsx", "settings/form/ConfirmDialog.tsx", "components/command-palette/CommandPalette.tsx", "components/join/JoinRequestToast.tsx", "components/join/LinkJoinMount.tsx", "components/analytics/chart-parts.tsx"];
    for (const file of overlays) expect(code(file), file).toMatch(SCOPED);
    // Anything that renders a Radix overlay primitive directly is one of them, or the detail panel:
    // a #1f1f1f card-coloured side panel, not an overlay surface.
    const NOT_OVERLAY = ["detail/IssueDetailMount.tsx"];
    const primitive = /\b(?:DialogPrimitive|PopoverPrimitive|SelectPrimitive|DropdownMenuPrimitive)\.(?:Sub)?Content\b/;
    const direct = files.filter((f) => /\.tsx$/.test(f) && primitive.test(code(f)) && !NOT_OVERLAY.includes(f));
    expect(direct.filter((f) => !overlays.includes(f))).toEqual([]);
  });
});
