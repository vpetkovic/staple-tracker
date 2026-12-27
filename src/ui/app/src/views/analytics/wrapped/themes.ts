/**
 * THE POSTER DIRECTIONS. Four are built in. Their colour lives in `wrapped.css` under
 * `[data-wrapped-theme]`, as the `--w-*` roles every chapter and every poster draws with. A theme a
 * person generates (`custom-themes.ts`) keeps one of the four layouts and brings its own roles,
 * written onto the element as inline values, so whatever draws with the roles needs no change.
 *
 * What a poster needs to know as a number (how heavy its figures are, how tight) lives here,
 * because the PNG is painted without CSS.
 */
import type { CSSProperties } from "react";
import type { Ink } from "./poster";

/** The layouts: what a theme does with rules, blocks, plates and cards. */
export type ThemeBase = "obsidian" | "print" | "signal" | "swiss";
export type ThemeId = ThemeBase | `custom-${string}`;

export interface ThemeSpec {
  readonly id: ThemeId;
  readonly base: ThemeBase;
  readonly name: string;
  readonly about: string;
  /** Two colours that stand for it in the switcher: its ground and its accent. */
  readonly swatch: readonly [ground: string, accent: string];
  readonly numeral: { readonly weight: number; readonly tracking: number; readonly mono: boolean };
  /** A generated theme's colours by role; null for the four the stylesheet knows. */
  readonly roles: Readonly<Record<Ink, string>> | null;
}

export const THEMES: readonly (ThemeSpec & { readonly id: ThemeBase })[] = [
  { id: "obsidian", base: "obsidian", name: "Obsidian", about: "Deep ink, hairlines, light oversized figures", swatch: ["#0d0c0e", "#e0a35c"], numeral: { weight: 250, tracking: -0.06, mono: false }, roles: null },
  { id: "print", base: "print", name: "Print", about: "Paper stock, two inks slightly out of register", swatch: ["#f4eee1", "#d4401c"], numeral: { weight: 800, tracking: -0.055, mono: false }, roles: null },
  { id: "signal", base: "signal", name: "Signal", about: "Solid colour blocks and heavy figures", swatch: ["#0a0a0a", "#c8ff3e"], numeral: { weight: 900, tracking: -0.065, mono: false }, roles: null },
  { id: "swiss", base: "swiss", name: "Staple", about: "The app's own surfaces, light or dark", swatch: ["var(--card)", "var(--viz-likely)"], numeral: { weight: 600, tracking: -0.05, mono: false }, roles: null },
];

export const builtIn = (base: ThemeBase): ThemeSpec => THEMES.find((theme) => theme.id === base)!;

/** The `--w-*` values a generated theme brings, or none. */
export const themeVars = (theme: ThemeSpec): Record<string, string> => (theme.roles ? Object.fromEntries(Object.entries(theme.roles).map(([role, colour]) => [`--w-${role}`, colour])) : {});

/** What an element wears to be drawn in a theme. `style` goes under the element's own. */
export function wear(theme: ThemeSpec, style: Record<string, string | number> = {}): { "data-wrapped-theme": ThemeBase; "data-wrapped-custom": "" | undefined; style: CSSProperties } {
  return { "data-wrapped-theme": theme.base, "data-wrapped-custom": theme.roles ? "" : undefined, style: { ...themeVars(theme), ...style } as CSSProperties };
}
