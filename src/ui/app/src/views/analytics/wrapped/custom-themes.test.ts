/** Generated themes: every colour readable whatever the dice say, a name for each, and a list that survives a reload and a bad one. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { contrast, hex } from "./colour";
import { canBeDark, changeRecipe, CUSTOM_KEY, customSpec, generateRecipe, MOST, nameOf, readRecipes, rerollRecipe, rolesOf, themeOf, type ThemeRecipe } from "./custom-themes";
import { palette } from "./poster-export";
import { builtIn, THEMES } from "./themes";

const recipe = (over: Partial<ThemeRecipe> = {}): ThemeRecipe => ({ id: "custom-a1", name: "Cobalt Nocturne", named: false, base: "obsidian", dark: true, ground: 260, accent: 250, turn: 180, ...over });
/** A die that comes up with these, in order, then again. */
const rolls = (...values: number[]) => {
  let at = 0;
  return () => values[at++ % values.length]!;
};

describe("colour", () => {
  it("measures contrast as WCAG does, either way round", () => {
    expect(contrast("#ffffff", "#000000")).toBeCloseTo(21, 5);
    expect(contrast("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
    expect(contrast("#ffffff", "#767676")).toBe(contrast("#767676", "#ffffff"));
  });

  it("turns OKLCH into the hex a screen shows, losing chroma it cannot show and not the hue", () => {
    expect(hex({ l: 1, c: 0, h: 0 })).toBe("#ffffff");
    expect(hex({ l: 0.628, c: 0.2577, h: 29.23 })).toBe("#ff0000");
    expect(hex({ l: 0.9, c: 0.4, h: 140 })).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe("the colours of a generated theme", () => {
  it("are readable on the ground and on the panel, for every layout and every hue", () => {
    const floors = { ink: 12, soft: 6, faint: 4.5, accent: 4.5, s1: 3, s2: 3, s3: 3, s4: 3, s5: 3, other: 3 } as const;
    for (const { base } of THEMES)
      for (const dark of [true, false])
        for (let accent = 0; accent < 360; accent += 12)
          for (const ground of [0, 75, 150, 260, 330]) {
            const roles = rolesOf({ base, dark, ground, accent, turn: 150 });
            for (const [role, floor] of Object.entries(floors)) for (const on of [roles.bg, roles.panel]) expect(contrast(roles[role as keyof typeof floors], on), `${base} ${dark} ${ground}/${accent} ${role}`).toBeGreaterThanOrEqual(floor);
            for (const block of [1, 2, 3, 4, 5, 6] as const) expect(contrast(roles[`b${block}`], roles[`on${block}`])).toBeGreaterThanOrEqual(7);
          }
  });

  it("keep Print's sheet light, whatever was asked", () => {
    expect(canBeDark("print")).toBe(false);
    expect(contrast(rolesOf(recipe({ base: "print", dark: true })).bg, "#ffffff")).toBeLessThan(1.4);
    expect(contrast(rolesOf(recipe({ base: "swiss", dark: true })).bg, "#ffffff")).toBeGreaterThan(14);
    expect(changeRecipe(recipe(), { base: "print" }, []).dark).toBe(false);
  });

  it("give Signal's blocks six colours, however the accent is paired", () => {
    for (const turn of [40, 120, 150, 180, 240, 320]) {
      const roles = rolesOf(recipe({ base: "signal", turn }));
      expect(new Set([1, 2, 3, 4, 5, 6].map((block) => roles[`b${block as 1}`])).size, `turn ${turn}`).toBe(6);
    }
  });

  it("give the five series five different colours, starting near the accent", () => {
    const { s1, s2, s3, s4, s5 } = rolesOf(recipe({ accent: 250 }));
    expect(new Set([s1, s2, s3, s4, s5]).size).toBe(5);
    // Blue first for a blue accent.
    expect(Number.parseInt(s1.slice(5), 16)).toBeGreaterThan(Number.parseInt(s1.slice(1, 3), 16));
  });
});

describe("making one", () => {
  it("takes the layout asked for and names it by its colour", () => {
    const made = generateRecipe("signal", [], rolls(0.9, 0.71, 0.1, 0.2, 0.5), "custom-x");
    expect(made).toMatchObject({ id: "custom-x", base: "signal", dark: true, accent: 255, named: false });
    expect(made.name).toMatch(/^Cobalt /);
    expect(nameOf({ base: "print", dark: false, ground: 0, accent: 25 })).toBe("Vermilion Press");
  });

  it("never gives two the same name", () => {
    const names: string[] = [];
    for (let count = 0; count < 12; count += 1) names.push(nameOf({ base: "print", dark: false, ground: 0, accent: 25 }, names));
    expect(new Set(names).size).toBe(12);
    expect(names).toContain("Vermilion Press 2");
  });

  it("re-rolls the colours and keeps the layout, and a name only when a person gave it", () => {
    const rolled = rerollRecipe(recipe(), [], rolls(0.1, 0.1, 0.9));
    expect(rolled).toMatchObject({ id: "custom-a1", base: "obsidian", dark: true, accent: 36 });
    expect(rolled.name).not.toBe("Cobalt Nocturne");
    const mine = changeRecipe(recipe(), { name: "Friday" }, []);
    expect(rerollRecipe(mine, [], rolls(0.1, 0.1, 0.9)).name).toBe("Friday");
  });

  it("becomes a theme with its layout's figures and its own colours", () => {
    const theme = customSpec(recipe({ base: "print", dark: false }));
    expect(theme).toMatchObject({ id: "custom-a1", base: "print", numeral: builtIn("print").numeral });
    expect(theme.swatch).toEqual([theme.roles!.bg, theme.roles!.accent]);
    for (let accent = 0; accent < 360; accent += 30) {
      const lightSignal = customSpec(recipe({ base: "signal", dark: false, accent, ground: 120 }));
      expect(contrast(lightSignal.swatch[0], lightSignal.swatch[1])).toBeGreaterThanOrEqual(4.5);
    }
    expect(themeOf("custom-a1", [recipe()]).name).toBe("Cobalt Nocturne");
    expect(themeOf("custom-gone", [recipe()]).id).toBe("obsidian");
  });
});

describe("keeping them", () => {
  it("reads back what it wrote, and drops whatever is not a recipe", () => {
    const good = [recipe(), recipe({ id: "custom-b2", base: "print", dark: false })];
    expect(readRecipes(JSON.stringify(good))).toEqual(good);
    expect(readRecipes(null)).toEqual([]);
    expect(readRecipes("{not json")).toEqual([]);
    expect(readRecipes('{"a":1}')).toEqual([]);
    const bad = [null, 4, { ...recipe(), id: "obsidian" }, { ...recipe(), id: 'custom-"><b' }, { ...recipe(), base: "neon" }, { ...recipe(), accent: "red; background: url(x)" }, { ...recipe(), ground: null }];
    expect(readRecipes(JSON.stringify([...bad, recipe(), recipe()]))).toEqual([recipe()]);
    expect(readRecipes(JSON.stringify([recipe({ accent: -30, ground: 725, base: "print", dark: true })]))[0]).toMatchObject({ accent: 330, ground: 5, dark: false });
    expect(readRecipes(JSON.stringify(Array.from({ length: 60 }, (_, index) => recipe({ id: `custom-n${index}` }))))).toHaveLength(MOST);
  });

  describe("in the browser", () => {
    let store: Map<string, string>;
    beforeEach(() => {
      store = new Map();
      vi.resetModules();
      vi.stubGlobal("window", { localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) }, addEventListener: () => {}, removeEventListener: () => {} });
    });
    afterEach(() => vi.unstubAllGlobals());

    it("saves each change under its key, survives a reload, and stops at the most it keeps", async () => {
      const first = (await import("./custom-themes")).customThemes;
      const made = first.add("print")!;
      first.change(made.id, (row, taken) => changeRecipe(row, { accent: 200 }, taken));
      expect(JSON.parse(store.get(CUSTOM_KEY)!)).toMatchObject([{ id: made.id, base: "print", accent: 200 }]);

      vi.resetModules();
      const again = (await import("./custom-themes")).customThemes;
      expect(again.all()).toMatchObject([{ id: made.id, accent: 200 }]);
      while (again.add("signal"));
      expect(again.all()).toHaveLength(MOST);
      again.remove(made.id);
      expect(again.all().some((row) => row.id === made.id)).toBe(false);
      expect(JSON.parse(store.get(CUSTOM_KEY)!)).toHaveLength(MOST - 1);
    });

    it("still works where storage is blocked, for as long as the page lives", async () => {
      vi.stubGlobal("window", { get localStorage() { throw new Error("blocked"); }, addEventListener: () => {}, removeEventListener: () => {} });
      const { customThemes } = await import("./custom-themes");
      expect(customThemes.all()).toEqual([]);
      expect(customThemes.add("swiss")).not.toBeNull();
      expect(customThemes.all()).toHaveLength(1);
    });
  });
});

describe("the colours a PNG is painted with", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A page whose one stylesheet is the built-in themes' ground, and whose elements resolve `var(--x)` from their own style first. */
  function page() {
    const made: { attributes: Record<string, string>; values: Record<string, string>; style: Record<string, unknown>; removed: boolean }[] = [];
    const sheet: Record<string, string> = { obsidian: "#0d0c0e", print: "#f4eee1", signal: "#0a0a0a", swiss: "#ffffff" };
    vi.stubGlobal("document", {
      body: { append: () => {} },
      createElement: () => {
        const element = { attributes: {} as Record<string, string>, values: {} as Record<string, string>, style: { setProperty: (name: string, value: string) => void (element.values[name] = value) } as Record<string, unknown>, removed: false, setAttribute: (name: string, value: string) => void (element.attributes[name] = value), remove: () => void (element.removed = true) };
        made.push(element);
        return element;
      },
    });
    vi.stubGlobal("getComputedStyle", (element: (typeof made)[number]) => ({ color: element.values[/var\((--[^)]+)\)/.exec(String(element.style.color))![1]!] ?? sheet[element.attributes["data-wrapped-theme"]!] }));
    return made;
  }

  it("are the generated theme's own, on its layout, and leave nothing behind on the page", () => {
    const made = page();
    const theme = customSpec(recipe());
    const { ink, done } = palette(theme);
    for (const [role, colour] of Object.entries(theme.roles!)) expect(ink(role)).toBe(colour);
    expect(made[0]!.attributes).toEqual({ "data-wrapped-theme": "obsidian", "data-wrapped-custom": "" });
    done();
    expect(made.map((element) => element.removed)).toEqual([true]);
  });

  it("are the stylesheet's for a built-in one", () => {
    const made = page();
    expect(palette(builtIn("print")).ink("bg")).toBe("#f4eee1");
    expect(made[0]!.values).toEqual({});
    expect(made[0]!.attributes).toEqual({ "data-wrapped-theme": "print" });
  });
});
