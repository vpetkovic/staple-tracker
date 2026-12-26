/**
 * GENERATED THEMES: a layout from the four, and colours nobody drew.
 *
 * A theme is kept as its recipe (a layout, light or dark, two hues and the pairing between them),
 * never as colours. The colours are worked out from it each time, so a saved recipe cannot carry a
 * value into a style that did not come from here, and every one of them has been through the same
 * contrast floor: figures at 12:1, sentences at 6:1, small text and the accent at 4.5:1, a mark at
 * 3:1, text on a solid block at 7:1, on the ground and on the panel both.
 *
 * The five series colours are not generated. Telling five things apart, with any colour vision, is
 * harder than looking good together, so they are one checked ring for dark and one for light, turned
 * to start near the accent. Every place that uses them prints the name beside the mark.
 *
 * They live in this browser (`staple:wrapped-custom-themes:v1`), at most `MOST` of them.
 */
import { useSyncExternalStore } from "react";
import { hex, readable, type Oklch } from "./colour";
import type { Ink } from "./poster";
import { builtIn, THEMES, type ThemeBase, type ThemeId, type ThemeSpec } from "./themes";

export const CUSTOM_KEY = "staple:wrapped-custom-themes:v1";
export const MOST = 24;

export interface ThemeRecipe {
  readonly id: `custom-${string}`;
  readonly name: string;
  /** The person typed the name: a new roll keeps it. */
  readonly named: boolean;
  readonly base: ThemeBase;
  readonly dark: boolean;
  /** Hues in degrees. */
  readonly ground: number;
  readonly accent: number;
  /** How far round from the accent its partner sits. */
  readonly turn: number;
}

/** Print lays ink over ink, which only darkens: it needs a light sheet. */
export const canBeDark = (base: ThemeBase): boolean => base !== "print";

// ------------------------------------------------------------------ colours

const wrap = (hue: number): number => ((Math.round(hue) % 360) + 360) % 360;
const away = (one: number, other: number): number => Math.min(wrap(one - other), wrap(other - one));

/** Checked in this order, end to end, for neighbours that stay apart with any colour vision. */
const RINGS = {
  dark: [{ l: 0.65, c: 0.14, h: 61 }, { l: 0.64, c: 0.13, h: 257 }, { l: 0.58, c: 0.15, h: 34 }, { l: 0.62, c: 0.11, h: 187 }, { l: 0.67, c: 0.15, h: 305 }],
  light: [{ l: 0.58, c: 0.19, h: 35 }, { l: 0.48, c: 0.12, h: 253 }, { l: 0.63, c: 0.13, h: 76 }, { l: 0.51, c: 0.17, h: 333 }, { l: 0.53, c: 0.12, h: 152 }],
} as const satisfies Record<string, readonly Oklch[]>;

/** The hue a full, clear colour wants: yellows and limes are only themselves when they are light. */
const bright = (hue: number): number => 0.72 + 0.16 * Math.max(0, Math.cos(((hue - 115) * Math.PI) / 180));

/** `count` hues that start with these: each next one is the furthest from all before it. */
function spread(hues: readonly number[], count: number): number[] {
  const out = [...hues];
  const room = (hue: number): number => Math.min(...out.map((other) => away(hue, other)));
  while (out.length < count) out.push(Array.from({ length: 24 }, (_, step) => step * 15).reduce((best, hue) => (room(hue) > room(best) ? hue : best)));
  return out;
}

export function rolesOf(recipe: Pick<ThemeRecipe, "base" | "dark" | "ground" | "accent" | "turn">): Record<Ink, string> {
  const dark = recipe.dark && canBeDark(recipe.base);
  const { ground: g, accent: a } = recipe;
  const partner = wrap(a + recipe.turn);
  const tint = recipe.base === "swiss" ? 0.45 : 1;
  const bg = hex(dark ? { l: 0.165, c: 0.022 * tint, h: g } : { l: 0.952, c: 0.026 * tint, h: g });
  const panel = hex(dark ? { l: 0.215, c: 0.026 * tint, h: g } : { l: 0.982, c: 0.013 * tint, h: g });
  const grounds = [bg, panel];
  const accent = readable({ l: dark ? bright(a) : 0.56, c: 0.19, h: a }, grounds, 4.5);
  const ring = RINGS[dark ? "dark" : "light"];
  const start = ring.reduce((best, slot, index) => (away(slot.h, a) < away(ring[best]!.h, a) ? index : best), 0);
  const series = ring.map((_, index) => readable(ring[(start + index) % ring.length]!, grounds, 3));
  // Signal's blocks: the accent and its partner first, then whatever is furthest from those, and one that is nearly the ink.
  const blocks = spread([a, partner], 5).map((hue, index) => {
    const deep = index === 3;
    const fill: Oklch = { l: deep ? 0.44 : bright(hue) + 0.05, c: deep ? 0.2 : 0.18, h: hue };
    const text = deep ? "#ffffff" : "#0b0b0b";
    return { fill: readable(fill, [text], 7), text };
  });
  const plain = dark ? { fill: hex({ l: 0.96, c: 0.012, h: g }), text: "#0b0b0b" } : { fill: hex({ l: 0.22, c: 0.03, h: g }), text: "#ffffff" };
  const block = [...blocks, plain];
  const [s1, s2, s3, s4, s5] = series as [string, string, string, string, string];
  return {
    bg,
    panel,
    ink: readable({ l: dark ? 0.955 : 0.2, c: 0.018, h: g }, grounds, 12),
    soft: readable({ l: dark ? 0.76 : 0.42, c: 0.022, h: g }, grounds, 6),
    faint: readable({ l: dark ? 0.64 : 0.52, c: 0.02, h: g }, grounds, 4.5),
    rule: hex({ l: dark ? 0.33 : 0.84, c: 0.022 * tint, h: g }),
    track: hex({ l: dark ? 0.27 : 0.895, c: 0.024 * tint, h: g }),
    accent,
    // Obsidian's light off the corner; the second ink of Print.
    glow: hex(dark ? { l: 0.36, c: 0.09, h: a } : { l: 0.86, c: 0.09, h: a }),
    ink2: hex({ l: dark ? 0.7 : 0.77, c: 0.15, h: partner }),
    s1, s2, s3, s4, s5,
    other: readable({ l: dark ? 0.55 : 0.62, c: 0.018, h: g }, grounds, 3),
    b1: block[0]!.fill, b2: block[1]!.fill, b3: block[2]!.fill, b4: block[3]!.fill, b5: block[4]!.fill, b6: block[5]!.fill,
    on1: block[0]!.text, on2: block[1]!.text, on3: block[2]!.text, on4: block[3]!.text, on5: block[4]!.text, on6: block[5]!.text,
  };
}

// ------------------------------------------------------------------ names

/** The word for a hue, by where it ends. */
const HUES: readonly (readonly [until: number, word: string])[] = [[18, "Rose"], [36, "Vermilion"], [56, "Copper"], [78, "Amber"], [100, "Saffron"], [122, "Citron"], [142, "Moss"], [160, "Sage"], [180, "Jade"], [204, "Lagoon"], [232, "Cerulean"], [262, "Cobalt"], [284, "Iris"], [306, "Violet"], [330, "Orchid"], [348, "Magenta"], [360, "Rose"]];
const NOUNS: Readonly<Record<ThemeBase, { readonly dark: readonly string[]; readonly light: readonly string[] }>> = {
  obsidian: { dark: ["Nocturne", "Vesper", "Ember"], light: ["Daybreak", "Vellum", "Almanac"] },
  print: { dark: ["Press"], light: ["Press", "Broadside", "Folio"] },
  signal: { dark: ["Signal", "Relay", "Pulse"], light: ["Marquee", "Semaphore", "Parade"] },
  swiss: { dark: ["Grid", "Ledger", "Standard"], light: ["Grid", "Ledger", "Standard"] },
};
export function nameOf(recipe: Pick<ThemeRecipe, "base" | "dark" | "ground" | "accent">, taken: readonly string[] = []): string {
  const accent = wrap(recipe.accent);
  const ground = wrap(recipe.ground);
  const word = HUES.find(([until]) => accent < until)![1];
  const nouns = NOUNS[recipe.base][recipe.dark && canBeDark(recipe.base) ? "dark" : "light"];
  const first = ground % nouns.length;
  const names = nouns.map((_, index) => `${word} ${nouns[(first + index) % nouns.length]}`);
  const free = names.find((name) => !taken.includes(name));
  if (free) return free;
  for (let count = 2; ; count += 1) if (!taken.includes(`${names[0]} ${count}`)) return `${names[0]} ${count}`;
}

// ------------------------------------------------------------------ making and changing one

const TURNS = [180, 150, 210, 120, 240, 40, 320];
type Dice = () => number;
const newId = (): ThemeRecipe["id"] => `custom-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function colours(roll: Dice): Pick<ThemeRecipe, "ground" | "accent" | "turn"> {
  const accent = Math.floor(roll() * 360);
  const turn = TURNS[Math.floor(roll() * TURNS.length)]!;
  // A ground in the accent's family, in its partner's, or a warm or cool neutral.
  const ground = [accent + (roll() - 0.5) * 40, accent + turn, 75, 260][Math.floor(roll() * 4)]!;
  return { accent, turn, ground: wrap(ground) };
}

export function generateRecipe(base: ThemeBase, taken: readonly string[], roll: Dice = Math.random, id: ThemeRecipe["id"] = newId()): ThemeRecipe {
  // Each layout's own habit, with an exception now and then.
  const usual = base !== "print" && base !== "swiss";
  const dark = canBeDark(base) && (roll() < 0.25 ? !usual : usual);
  const made = { base, dark, ...colours(roll) };
  return { id, named: false, name: nameOf(made, taken), ...made };
}

/** The recipe with something about it changed; its name follows its colour until a person gives it one. */
export function changeRecipe(recipe: ThemeRecipe, change: Partial<Omit<ThemeRecipe, "id">>, taken: readonly string[]): ThemeRecipe {
  const next = { ...recipe, ...change };
  const dark = next.dark && canBeDark(next.base);
  if (change.name !== undefined) return { ...next, dark, named: true };
  return { ...next, dark, name: next.named ? next.name : nameOf({ ...next, dark }, taken) };
}
export const rerollRecipe = (recipe: ThemeRecipe, taken: readonly string[], roll: Dice = Math.random): ThemeRecipe => changeRecipe(recipe, colours(roll), taken);

export function customSpec(recipe: ThemeRecipe): ThemeSpec {
  const roles = rolesOf(recipe);
  const { numeral, name } = builtIn(recipe.base);
  return { id: recipe.id, base: recipe.base, name: recipe.name, about: `${recipe.name}, on ${name}'s layout`, swatch: [roles.bg, recipe.base === "signal" && recipe.dark ? roles.b1 : roles.accent], numeral, roles };
}

// ------------------------------------------------------------------ keeping them

/** A saved list as far as it can be trusted: anything that is not a recipe is dropped. */
export function readRecipes(raw: string | null): ThemeRecipe[] {
  let list: unknown;
  try {
    list = JSON.parse(raw ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  return list.flatMap((row: unknown): ThemeRecipe[] => {
    if (typeof row !== "object" || row === null) return [];
    const { id, name, named, base, dark, ground, accent, turn } = row as Record<string, unknown>;
    const hue = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
    if (typeof id !== "string" || !/^custom-[a-z0-9]+$/.test(id) || seen.has(id)) return [];
    const layout = THEMES.find((theme) => theme.id === base)?.id;
    if (typeof name !== "string" || !layout || !hue(ground) || !hue(accent) || !hue(turn)) return [];
    seen.add(id);
    return [{ id: id as ThemeRecipe["id"], name: name.slice(0, NAME_LENGTH), named: named === true, base: layout, dark: dark === true && canBeDark(layout), ground: wrap(ground), accent: wrap(accent), turn: wrap(turn) }];
  }).slice(0, MOST);
}
export const NAME_LENGTH = 32;

let recipes: readonly ThemeRecipe[] | null = null;
const listeners = new Set<() => void>();
const NONE: readonly ThemeRecipe[] = [];

function saved(): readonly ThemeRecipe[] {
  if (recipes) return recipes;
  try {
    recipes = readRecipes(window.localStorage.getItem(CUSTOM_KEY));
  } catch {
    recipes = NONE;
  }
  return recipes;
}
function keep(next: readonly ThemeRecipe[]): void {
  recipes = next;
  try {
    window.localStorage.setItem(CUSTOM_KEY, JSON.stringify(next));
  } catch {
    /* storage blocked or full: they last as long as the page */
  }
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another tab made one or let one go.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== CUSTOM_KEY && event.key !== null) return;
    recipes = null;
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** The themes this browser made, and how to make, change and delete one. */
export const customThemes = {
  all: saved,
  add(base: ThemeBase): ThemeRecipe | null {
    const now = saved();
    if (now.length >= MOST) return null;
    const made = generateRecipe(base, now.map((row) => row.name));
    keep([...now, made]);
    return made;
  },
  change(id: string, how: (recipe: ThemeRecipe, taken: readonly string[]) => ThemeRecipe): void {
    const now = saved();
    const taken = now.filter((row) => row.id !== id).map((row) => row.name);
    keep(now.map((row) => (row.id === id ? how(row, taken) : row)));
  },
  remove(id: string): void {
    keep(saved().filter((row) => row.id !== id));
  },
};

export function useCustomThemes(): readonly ThemeRecipe[] {
  return useSyncExternalStore(subscribe, saved, () => NONE);
}

/** Every theme there is: the four, then this browser's own. */
const specs = new WeakMap<ThemeRecipe, ThemeSpec>();
export const allThemes = (own: readonly ThemeRecipe[]): readonly ThemeSpec[] => [...THEMES, ...own.map((recipe) => {
  let spec = specs.get(recipe);
  if (!spec) specs.set(recipe, (spec = customSpec(recipe)));
  return spec;
})];
/** The theme with this id; one that is gone gives way to the first. */
export const themeOf = (id: ThemeId, own: readonly ThemeRecipe[]): ThemeSpec => allThemes(own).find((theme) => theme.id === id) ?? THEMES[0]!;

