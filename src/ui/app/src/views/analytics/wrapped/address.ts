/**
 * The year in review's own part of the address: `edition`, `year`, `theme`, `show` and, for one
 * workspace, `workspace`. They are written while the lens is open and taken away when it closes, so
 * they never ride along on another lens. The theme is also remembered by this browser.
 */
import type { WrappedTheme } from "./themes";
import { THEMES } from "./themes";
import type { Edition } from "./types";

export type Show = "story" | "wall" | "share";

export interface WrappedPlace {
  readonly edition: Edition;
  readonly year: number;
  readonly workspace: string;
  readonly theme: WrappedTheme;
  readonly show: Show;
}

const THEME_KEY = "staple:wrapped-theme";
const isTheme = (value: string | null): value is WrappedTheme => THEMES.some((theme) => theme.id === value);

export function readPlace(search: string, known: { years: readonly number[]; workspaces: readonly { slug: string }[] }, remembered: string | null = null): WrappedPlace {
  const params = new URLSearchParams(search);
  const year = Number(params.get("year"));
  const edition = params.get("edition");
  const workspace = params.get("workspace") ?? "";
  const theme = params.get("theme");
  const show = params.get("show");
  return {
    edition: edition === "workspace" || edition === "ai" ? edition : "overall",
    year: known.years.includes(year) ? year : known.years[0]!,
    workspace: known.workspaces.some((row) => row.slug === workspace) ? workspace : (known.workspaces[0]?.slug ?? ""),
    theme: isTheme(theme) ? theme : isTheme(remembered) ? remembered : "obsidian",
    show: show === "wall" || show === "share" ? show : "story",
  };
}

const OWN = ["edition", "year", "theme", "show"] as const;

export function withPlace(href: string, place: WrappedPlace | null): string {
  const url = new URL(href);
  for (const key of OWN) url.searchParams.delete(key);
  if (place) {
    // The period is the other lenses' filter: this one is a whole year.
    for (const key of ["period", "from", "to"]) url.searchParams.delete(key);
    for (const key of OWN) url.searchParams.set(key, String(place[key]));
    if (place.edition === "workspace") url.searchParams.set("workspace", place.workspace);
    else url.searchParams.delete("workspace");
  }
  return url.toString();
}

export function rememberedTheme(): string | null {
  try {
    return window.localStorage.getItem(THEME_KEY);
  } catch {
    return null;
  }
}
export function rememberTheme(theme: WrappedTheme): void {
  try {
    window.localStorage.setItem(THEME_KEY, theme);
  } catch {
    /* a per-browser preference, best effort */
  }
}
