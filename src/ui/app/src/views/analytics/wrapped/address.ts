/**
 * The year in review's own part of the address: `edition`, `year`, `theme`, `show` and, for one
 * workspace, `workspace`. They are written while the lens is open and taken away when it closes, so
 * they never ride along on another lens. The theme is also remembered by this browser.
 */
import type { WrappedYearSummary } from "@/lib/analytics-api";
import { WRAPPED_PARAMS } from "@/lib/session-url";
import type { ThemeRecipe } from "./custom-themes";
import { THEMES, type ThemeId } from "./themes";
import type { Edition } from "./types";

export type Show = "story" | "wall" | "share";

export interface WrappedPlace {
  readonly edition: Edition;
  readonly year: number;
  readonly workspace: string;
  readonly theme: ThemeId;
  readonly show: Show;
}

const THEME_KEY = "staple:wrapped-theme";

/** The years and the workspaces an edition can be about, once the server has said. */
export interface Known {
  /** Newest first. */
  readonly years: readonly Pick<WrappedYearSummary, "year" | "done" | "complete">[];
  readonly workspaces: readonly { readonly slug: string; readonly prefix: string }[];
  /** There is an edition for every workspace together. A page for one workspace has none. */
  readonly all: boolean;
}

/** What the address, or a landing, asks for before anyone has checked it: `year` is 0 when it names none. */
export function askedPlace(search: string, own: readonly Pick<ThemeRecipe, "id">[] = [], remembered: string | null = null): WrappedPlace {
  const params = new URLSearchParams(search);
  // A generated theme lives in the browser that made it: a link that names one opens in the usual theme elsewhere.
  const isTheme = (value: string | null): value is ThemeId => [...THEMES, ...own].some((theme) => theme.id === value);
  const edition = params.get("edition");
  const theme = params.get("theme");
  const show = params.get("show");
  return {
    edition: edition === "workspace" || edition === "ai" ? edition : "overall",
    year: Number(params.get("year")) || 0,
    workspace: params.get("workspace") ?? "",
    theme: isTheme(theme) ? theme : isTheme(remembered) ? remembered : "obsidian",
    show: show === "wall" || show === "share" ? show : "story",
  };
}

/** The place itself: a year there is, a workspace there is, an edition this page has. Null with no year to show. */
export function settlePlace(asked: WrappedPlace, { years, workspaces, all }: Known): WrappedPlace | null {
  // The newest year with something finished: on the first of January the new one has nothing to say yet.
  const usual = years.find((row) => row.done > 0) ?? years[0];
  if (!usual) return null;
  const there = workspaces.some((row) => row.slug === asked.workspace);
  const edition = asked.edition === "ai" ? "ai" : !all ? "workspace" : asked.edition === "workspace" && there ? "workspace" : "overall";
  return {
    ...asked,
    edition,
    year: years.some((row) => row.year === asked.year) ? asked.year : usual.year,
    workspace: there ? asked.workspace : (workspaces[0]?.slug ?? ""),
  };
}

export function withPlace(href: string, place: WrappedPlace | null): string {
  const url = new URL(href);
  for (const key of WRAPPED_PARAMS) url.searchParams.delete(key);
  if (place) {
    // The period is the other lenses' filter: this one is a whole year.
    for (const key of ["period", "from", "to"]) url.searchParams.delete(key);
    for (const key of WRAPPED_PARAMS) url.searchParams.set(key, String(place[key]));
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
export function rememberTheme(theme: ThemeId): void {
  try {
    window.localStorage.setItem(THEME_KEY, theme);
  } catch {
    /* a per-browser preference, best effort */
  }
}
