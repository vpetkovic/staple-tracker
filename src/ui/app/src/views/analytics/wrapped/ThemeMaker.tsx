/**
 * MAKING A THEME: one press generates it and wears it, and it can be turned from there. The four
 * built-in ones are never changed: a new theme starts from the layout of the one that is on.
 *
 * Everything takes effect on the page behind as it is moved, and is kept as it is changed; there is
 * nothing to save.
 */
import { Dices, Palette, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SEGMENT, SEGMENT_IDLE, SEGMENT_PRESSED, SEGMENT_TRACK } from "@/components/ui/segmented";
import { cn } from "@/lib/utils";
import { allThemes, canBeDark, changeRecipe, customThemes, MOST, NAME_LENGTH, rerollRecipe, useCustomThemes, type ThemeRecipe } from "./custom-themes";
import { PosterSvg } from "./PosterSvg";
import type { Scene } from "./poster";
import { THEMES, type ThemeId, type ThemeSpec } from "./themes";

export function ThemeSwitch({ value, onChange, compact, poster }: { value: ThemeSpec; onChange: (theme: ThemeId) => void; compact: boolean; poster: Scene }) {
  const own = useCustomThemes();
  const themes = allThemes(own);
  // The one that is on is in sight, however many there are.
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = strip.current;
    const chosen = box?.querySelector<HTMLElement>("[aria-pressed=true]");
    if (!box || !chosen || box.scrollWidth <= box.clientWidth) return;
    box.scrollLeft = chosen.offsetLeft - (box.clientWidth - chosen.offsetWidth) / 2;
  }, [value.id, themes.length]);
  return (
    <div className="flex min-w-0 items-center gap-1">
      <div ref={strip} role="group" aria-label="Theme" data-wrapped-themes className={cn("relative flex min-w-0 items-center gap-0.5 overflow-x-auto overflow-y-hidden overscroll-x-contain p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden", own.length > 0 && "max-md:[mask-image:linear-gradient(to_right,#000_calc(100%-10px),transparent)]")}>
        {themes.map((theme) => {
          const on = theme.id === value.id;
          const named = !compact && theme.roles === null;
          return (
            <button
              key={theme.id}
              type="button"
              aria-pressed={on}
              aria-label={`${theme.name} theme`}
              title={theme.about}
              data-wrapped-theme-choice={theme.id}
              onClick={() => onChange(theme.id)}
              className={cn("focus-ring relative inline-flex h-7 min-h-0 min-w-7 shrink-0 items-center justify-center gap-1.5 rounded-md text-label font-medium transition-colors before:absolute before:-inset-y-1 before:inset-x-0 before:content-['']", named ? "xl:px-2" : "px-0", on ? "text-foreground" : "text-text-secondary hover:bg-surface-hover hover:text-foreground", on && named && "xl:bg-surface-active")}
            >
              <span aria-hidden className={cn("grid size-[18px] place-items-center rounded-full border border-border-strong forced-color-adjust-none", on && "ring-2 ring-foreground ring-offset-2 ring-offset-background", on && named && "xl:ring-0 xl:ring-offset-0")} style={{ background: theme.swatch[0] }}>
                <span className="size-2 rounded-full" style={{ background: theme.swatch[1] }} />
              </span>
              <span className={named ? "max-xl:sr-only" : "sr-only"}>{theme.name}</span>
            </button>
          );
        })}
      </div>
      <ThemeMaker value={value} recipe={own.find((row) => row.id === value.id) ?? null} full={own.length >= MOST} onChange={onChange} compact={compact} poster={poster} />
    </div>
  );
}

function ThemeMaker({ value, recipe, full, onChange, compact, poster }: { value: ThemeSpec; recipe: ThemeRecipe | null; full: boolean; onChange: (theme: ThemeId) => void; compact: boolean; poster: Scene }) {
  const [open, setOpen] = useState(false);
  const generate = () => {
    const made = customThemes.add(value.base);
    if (made) onChange(made.id);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {compact ? (
          <button type="button" aria-label="Make a theme" className="focus-ring relative inline-flex size-8 min-h-0 shrink-0 items-center justify-center rounded-md hover:bg-surface-hover before:absolute before:-inset-1.5 before:content-['']" data-wrapped-make=""><Palette aria-hidden className="size-[18px]" /></button>
        ) : (
          <Button variant="ghost" size="sm" className="shrink-0 px-2 max-[1500px]:w-8 max-[1500px]:px-0" title="Make a theme" aria-label="Make a theme" data-wrapped-make=""><Palette aria-hidden /><span className="max-[1500px]:sr-only">Make a theme</span></Button>
        )}
      </PopoverTrigger>
      <PopoverContent align={compact ? "end" : "start"} collisionPadding={8} className="w-[21rem] max-w-[calc(100vw-1rem)] p-3" data-wrapped-maker={recipe ? "edit" : "new"}>
        <div className="flex gap-3">
          <div className="w-[76px] shrink-0"><PosterSvg scene={poster} id="maker" decorative /></div>
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            {recipe ? <NameField key={recipe.id} recipe={recipe} /> : <p className="m-0 text-body"><span className="block font-medium">{value.name}</span><span className="text-label text-muted-foreground">Generate a theme with its layout and new colours. The built-in ones stay as they are.</span></p>}
            <div className="mt-auto flex gap-1.5">
              <Button size="sm" className="w-press flex-1" disabled={full} title={full ? `${MOST} is the most this browser keeps` : undefined} onClick={generate} data-wrapped-generate=""><Sparkles aria-hidden />{recipe ? "New" : "Generate theme"}</Button>
              {recipe ? (
                <>
                  <Button size="sm" variant="outline" className="w-press flex-1" onClick={() => customThemes.change(recipe.id, (row, taken) => rerollRecipe(row, taken))} data-wrapped-reroll=""><Dices aria-hidden />Re-roll</Button>
                  <Button size="icon-sm" variant="outline" className="w-press" aria-label={`Delete ${recipe.name}`} title="Delete" onClick={() => { customThemes.remove(recipe.id); onChange(recipe.base); }} data-wrapped-delete=""><Trash2 aria-hidden /></Button>
                </>
              ) : null}
            </div>
          </div>
        </div>
        {full ? <p className="mt-2 mb-0 text-label text-muted-foreground">{`This browser keeps ${MOST} themes. Delete one to make another.`}</p> : null}
        {recipe ? <Turns recipe={recipe} /> : null}
      </PopoverContent>
    </Popover>
  );
}

function NameField({ recipe }: { recipe: ThemeRecipe }) {
  const [typed, setTyped] = useState<string | null>(null);
  const settle = () => {
    const name = typed?.trim();
    if (name && name !== recipe.name) customThemes.change(recipe.id, (row, taken) => changeRecipe(row, { name }, taken));
    setTyped(null);
  };
  return <Input aria-label="Theme name" value={typed ?? recipe.name} maxLength={NAME_LENGTH} onChange={(event) => setTyped(event.target.value)} onBlur={settle} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} className="h-8 min-h-0 px-2 text-base font-medium md:text-body" data-wrapped-theme-name="" />;
}

function Turns({ recipe }: { recipe: ThemeRecipe }) {
  const change = (how: Partial<ThemeRecipe>) => customThemes.change(recipe.id, (row, taken) => changeRecipe(row, how, taken));
  return (
    <div className="mt-3 flex flex-col gap-3 border-t pt-3">
      <div role="group" aria-label="Layout" className={cn(SEGMENT_TRACK, "flex")}>
        {THEMES.map((theme) => (
          <button key={theme.id} type="button" aria-pressed={recipe.base === theme.base} title={theme.about} onClick={() => change({ base: theme.base })} className={cn(SEGMENT, "flex-1 cursor-pointer px-1", recipe.base === theme.base ? SEGMENT_PRESSED : SEGMENT_IDLE)} data-wrapped-layout={theme.base}>{theme.name}</button>
        ))}
      </div>
      <Hue label="Accent" value={recipe.accent} onChange={(accent) => change({ accent })} chroma={0.17} light={0.68} />
      <Hue label="Ground" value={recipe.ground} onChange={(ground) => change({ ground })} chroma={0.07} light={recipe.dark ? 0.42 : 0.86} />
      {canBeDark(recipe.base) ? (
        <div role="group" aria-label="Light or dark" className={cn(SEGMENT_TRACK, "flex")}>
          {[true, false].map((dark) => (
            <button key={String(dark)} type="button" aria-pressed={recipe.dark === dark} onClick={() => change({ dark })} className={cn(SEGMENT, "flex-1 cursor-pointer", recipe.dark === dark ? SEGMENT_PRESSED : SEGMENT_IDLE)} data-wrapped-dark={String(dark)}>{dark ? "Dark" : "Light"}</button>
          ))}
        </div>
      ) : (
        <p className="m-0 text-label text-muted-foreground">Print lays ink over ink, so its sheet is always light.</p>
      )}
    </div>
  );
}

function Hue({ label, value, onChange, chroma, light }: { label: string; value: number; onChange: (hue: number) => void; chroma: number; light: number }) {
  const stops = Array.from({ length: 13 }, (_, index) => `oklch(${light} ${chroma} ${index * 30})`).join(", ");
  return (
    <label className="flex items-center gap-3 text-label font-medium text-text-secondary">
      <span className="w-12 shrink-0">{label}</span>
      <input type="range" min={0} max={359} value={value} onChange={(event) => onChange(Number(event.target.value))} className="w-hue focus-ring" style={{ backgroundImage: `linear-gradient(to right, ${stops})` }} data-wrapped-hue={label.toLowerCase()} />
    </label>
  );
}
