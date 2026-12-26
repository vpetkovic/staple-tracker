/**
 * THE FOUR POSTER DIRECTIONS. Colour lives in `wrapped.css` under `[data-wrapped-theme]`, as the
 * `--w-*` roles every chapter and every poster draws with; what a poster needs to know as a number
 * (how heavy its figures are, how tight) lives here, because the PNG is painted without CSS.
 */
export type WrappedTheme = "obsidian" | "print" | "signal" | "swiss";

export interface ThemeSpec {
  readonly id: WrappedTheme;
  readonly name: string;
  readonly about: string;
  /** Two colours that stand for it in the switcher: its ground and its accent. */
  readonly swatch: readonly [ground: string, accent: string];
  readonly numeral: { readonly weight: number; readonly tracking: number; readonly mono: boolean };
}

export const THEMES: readonly ThemeSpec[] = [
  { id: "obsidian", name: "Obsidian", about: "Deep ink, hairlines, light oversized figures", swatch: ["#0d0c0e", "#e0a35c"], numeral: { weight: 250, tracking: -0.06, mono: false } },
  { id: "print", name: "Print", about: "Paper stock, two inks slightly out of register", swatch: ["#f4eee1", "#d4401c"], numeral: { weight: 800, tracking: -0.055, mono: false } },
  { id: "signal", name: "Signal", about: "Solid colour blocks and heavy figures", swatch: ["#0a0a0a", "#c8ff3e"], numeral: { weight: 900, tracking: -0.065, mono: false } },
  { id: "swiss", name: "Staple", about: "The app's own surfaces, light or dark", swatch: ["var(--card)", "var(--viz-likely)"], numeral: { weight: 600, tracking: -0.05, mono: false } },
];

export const themeSpec = (id: WrappedTheme): ThemeSpec => THEMES.find((theme) => theme.id === id)!;
