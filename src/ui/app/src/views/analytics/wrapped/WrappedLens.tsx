/**
 * WRAPPED, the year in review: the fourth lens of Analytics.
 *
 * Which edition and which year are the page's filters, so they sit in the page-name row with the
 * lenses (`WrappedFilters`). How it is shown sits in the strip under them: the Story, the Wall or
 * the pictures to share, the theme, and what is hidden. Everything drawn comes from one report
 * (`use-wrapped.ts`) turned into chapters once (`chapters.ts`).
 */
import { BellRing, CalendarDays, Check, ChevronDown, CircleDollarSign, Copy, Download, Ellipsis, EyeOff, Share } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SEGMENT, SEGMENT_IDLE, SEGMENT_PRESSED, SEGMENT_TRACK } from "@/components/ui/segmented";
import { whenHistoryIsFree, replaceUrl } from "@/lib/back-to-close";
import type { AnalyticsLanding } from "@/lib/session";
import { navigateTo, useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { dismissPromo, previewPromo, useWrappedPromo } from "@/lib/wrapped-promo";
import { readPlace, rememberedTheme, rememberTheme, withPlace, type Show, type WrappedPlace } from "./address";
import { buildChapters, editionTitle, SHOW_ALL, type Hiding } from "./chapters";
import { customThemes, themeOf, useCustomThemes } from "./custom-themes";
import { HideSwitches } from "./HideSwitches";
import { summaryPoster } from "./poster";
import { PosterWall } from "./PosterWall";
import { SharePage } from "./SharePage";
import { StoryDeck } from "./StoryDeck";
import { ThemeSwitch } from "./ThemeMaker";
import { usePictures, type Pictures } from "./use-pictures";
import { useWrapped, useWrappedYears } from "./use-wrapped";
import "./wrapped.css";

/** Where the lens is, kept in the address while it is open (`address.ts`). */
export function useWrappedPlace(open: boolean, landing: AnalyticsLanding | null): [WrappedPlace, (next: Partial<WrappedPlace>) => void] {
  const known = useWrappedYears();
  const [place, setPlace] = useState<WrappedPlace>(() => {
    const read = readPlace(window.location.search, { ...known, own: customThemes.all() }, rememberedTheme());
    return landing?.lens === "wrapped" && landing.year ? { ...read, year: landing.year, edition: "overall" } : read;
  });
  const landed = useRef(landing?.seq ?? 0);
  useEffect(() => {
    if (!landing || landing.seq === landed.current) return;
    landed.current = landing.seq;
    if (landing.lens === "wrapped") setPlace((now) => ({ ...now, edition: "overall", year: landing.year ?? known.years[0] ?? now.year }));
  }, [landing, known.years]);
  useEffect(() => {
    whenHistoryIsFree(() => {
      if (new URL(window.location.href).searchParams.get("view") !== "analytics") return;
      replaceUrl(withPlace(window.location.href, open ? place : null));
    });
  }, [open, place]);
  const change = useCallback((next: Partial<WrappedPlace>) => {
    if (next.theme) rememberTheme(next.theme);
    setPlace((now) => ({ ...now, ...next }));
  }, []);
  return [place, change];
}

const CONTROL = "focus-ring relative inline-flex h-control-md min-h-0 shrink-0 items-center gap-1.5 rounded-md border bg-card px-2.5 text-body font-medium transition-colors hover:bg-surface-hover before:absolute before:-inset-y-1 before:inset-x-0 before:content-[''] pointer-coarse:before:-inset-y-[7px]";
const COMPACT = "h-[30px] gap-1 px-2";

export function WrappedFilters({ place, onChange, compact }: { place: WrappedPlace; onChange: (next: Partial<WrappedPlace>) => void; compact: boolean }) {
  const { years, workspaces } = useWrappedYears();
  const edition = place.edition === "workspace" ? `ws:${place.workspace}` : place.edition;
  const name = place.edition === "workspace" ? place.workspace : place.edition === "ai" ? "Your year in AI" : "All workspaces";
  const short = place.edition === "workspace" ? (workspaces.find((row) => row.slug === place.workspace)?.prefix ?? "") : place.edition === "ai" ? "AI" : "All";
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label={`Edition: ${name}`} className={cn(CONTROL, compact && COMPACT, "max-w-[13rem]")} data-wrapped-edition={place.edition}>
            <span className="truncate">{compact ? short : name}</span>
            <ChevronDown aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-56">
          <DropdownMenuRadioGroup value={edition} onValueChange={(value) => onChange(value.startsWith("ws:") ? { edition: "workspace", workspace: value.slice(3) } : { edition: value as "overall" | "ai" })}>
            <DropdownMenuRadioItem value="overall" className="text-body">All workspaces</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="ai" className="text-body">Your year in AI</DropdownMenuRadioItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-label font-medium text-text-tertiary">One workspace</DropdownMenuLabel>
            {workspaces.map((row) => <DropdownMenuRadioItem key={row.slug} value={`ws:${row.slug}`} className="text-body">{row.slug}</DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label={`Year: ${place.year}`} className={cn(CONTROL, compact && COMPACT, "tabular-nums")} data-wrapped-year={place.year}>
            {compact ? null : <CalendarDays aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />}
            {place.year}
            <ChevronDown aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-32">
          <DropdownMenuRadioGroup value={String(place.year)} onValueChange={(value) => onChange({ year: Number(value) })}>
            {years.map((year, index) => <DropdownMenuRadioItem key={year} value={String(year)} className="text-body tabular-nums">{year}{index === 0 ? <span className="ml-2 text-muted-foreground">so far</span> : null}</DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

/** A toolbar button that is its icon until there is room for its words. */
const FOLDED = "max-[1500px]:w-8 max-[1500px]:px-0";
const FOLDED_WORDS = "max-[1500px]:sr-only";

const SHOWS: readonly { id: Show; label: string }[] = [
  { id: "story", label: "Story" },
  { id: "wall", label: "Wall" },
  { id: "share", label: "Share" },
];

export function WrappedLens({ place, onChange, compact }: { place: WrappedPlace; onChange: (next: Partial<WrappedPlace>) => void; compact: boolean }) {
  const report = useWrapped(place);
  const theme = themeOf(place.theme, useCustomThemes());
  const [hide, setHide] = useState<Hiding>(SHOW_ALL);
  const chapters = useMemo(() => buildChapters(report, hide), [report, hide]);
  const fonts = useFontsReady();
  // `fonts` is not read by the poster: a new value means its lines have to be measured again.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const poster = useMemo(() => summaryPoster(report, theme, hide), [report, theme, hide, fonts]);

  // Another edition or year starts its story from the cover; another theme keeps the page, to compare.
  const story = `${report.edition}:${report.year}:${report.workspace?.slug ?? ""}`;
  const [turned, setTurned] = useState({ story, at: 0 });
  const at = turned.story === story ? turned.at : 0;

  const pictures = usePictures({ report, chapters, theme, hide, poster });

  return (
    <div className="relative flex h-full min-h-0 flex-col" data-wrapped={place.show}>
      <div className="flex h-11 shrink-0 items-center gap-2 border-b px-gutter max-md:justify-between" data-wrapped-toolbar>
        <div role="group" aria-label="How to see it" className={SEGMENT_TRACK}>
          {SHOWS.map((show) => (
            <button key={show.id} type="button" aria-pressed={place.show === show.id} data-wrapped-show={show.id} onClick={() => onChange({ show: show.id })} className={cn(SEGMENT, "cursor-pointer", place.show === show.id ? SEGMENT_PRESSED : SEGMENT_IDLE)}>
              {show.label}
            </button>
          ))}
        </div>
        <ThemeSwitch value={theme} onChange={(id) => onChange({ theme: id })} compact={compact} poster={poster} />
        <div className="flex shrink-0 items-center gap-1 md:ml-auto">
          <span role="status" className="sr-only">{pictures.said ?? ""}</span>
          {report.sample ? <span className="px-1 text-label whitespace-nowrap text-muted-foreground max-[1500px]:hidden" title="These figures are invented, to judge the design.">Sample figures</span> : null}
          {compact ? null : (
            <>
              <Button variant="ghost" size="sm" aria-pressed={hide.names} title="Workspaces become letters, titles become ticket numbers" className={cn(FOLDED, hide.names && "bg-surface-active")} onClick={() => setHide({ ...hide, names: !hide.names })} data-wrapped-redact="">
                <EyeOff aria-hidden />
                <span className={FOLDED_WORDS}>Hide names</span>
              </Button>
              <Button variant="ghost" size="sm" aria-pressed={hide.money} title="Spend and cost are left out; the return stays" className={cn(FOLDED, hide.money && "bg-surface-active")} onClick={() => setHide({ ...hide, money: !hide.money })} data-wrapped-hide-money="">
                <CircleDollarSign aria-hidden />
                <span className={FOLDED_WORDS}>Hide money</span>
              </Button>
              {pictures.canShare ? <Button variant="ghost" size="icon" aria-label="Share the poster" title="Share the poster" onPointerDown={() => pictures.prepare("poster")} onClick={() => pictures.share("poster")} data-wrapped-share=""><Share aria-hidden /></Button> : null}
              <Button variant="ghost" size="icon" aria-label="Copy Markdown" title="Copy Markdown" onClick={pictures.copy} data-wrapped-copy="">{pictures.copied ? <Check aria-hidden /> : <Copy aria-hidden />}</Button>
              <Button variant="ghost" size="icon" aria-label="Save the poster as a PNG" title="Save the poster as a PNG" onClick={() => pictures.save("poster")} data-wrapped-save=""><Download aria-hidden /></Button>
            </>
          )}
          <MoreMenu year={report.year} compact={compact} hide={hide} onHide={setHide} pictures={pictures} sample={report.sample} />
        </div>
      </div>
      {place.show === "story" ? (
        <StoryDeck chapters={chapters} theme={theme} poster={poster} title={`${editionTitle(report, hide)}, ${report.year} in review`} at={at} onTurn={(next) => setTurned({ story, at: next })} pictures={pictures} onWall={() => onChange({ show: "wall" })} />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto" key={place.show} tabIndex={-1}>
          {place.show === "wall" ? (
            <PosterWall report={report} chapters={chapters} theme={theme} pictures={pictures} phone={compact} />
          ) : (
            <SharePage key={`${story}:${fonts}`} report={report} chapters={chapters} theme={theme} hide={hide} onHide={setHide} pictures={pictures} />
          )}
        </div>
      )}
      {/* For the eye: the toolbar's status says it aloud, and the share page has it beside its buttons. */}
      {place.show === "share" ? null : <p aria-hidden className="w-said" data-shown={pictures.said ? "" : undefined}>{pictures.said ?? ""}</p>}
    </div>
  );
}

/** The year-end cue, and on a phone everything the strip has no room for. */
function MoreMenu({ year, compact, hide, onHide, pictures, sample }: { year: number; compact: boolean; hide: Hiding; onHide: (next: Hiding) => void; pictures: Pictures; sample: boolean }) {
  const session = useSession();
  const promo = useWrappedPromo();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {compact ? (
          <button type="button" aria-label="More" className="focus-ring relative inline-flex size-8 min-h-0 items-center justify-center rounded-md hover:bg-surface-hover before:absolute before:-inset-1.5 before:content-['']" data-wrapped-more=""><Ellipsis aria-hidden className="size-[18px]" /></button>
        ) : (
          <Button variant="ghost" size="sm" className={FOLDED} title="Preview the year-end cue in the Inbox and the rail" onClick={() => promo ?? previewPromo(year)} data-wrapped-cue="">
            <BellRing aria-hidden />
            <span className={FOLDED_WORDS}>Year-end cue</span>
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-3">
        {compact ? (
          <div className="mb-3 border-b pb-3">
            <div className="grid grid-cols-2 gap-2">
              {pictures.canShare ? <Button size="sm" className="w-press col-span-2" onPointerDown={() => pictures.prepare("poster")} onClick={() => pictures.share("poster")} data-wrapped-share=""><Share aria-hidden />Share the poster</Button> : null}
              <Button size="sm" variant={pictures.canShare ? "outline" : "default"} className="w-press" onClick={() => pictures.save("poster")}><Download aria-hidden />Save PNG</Button>
              <Button size="sm" variant="outline" className="w-press" onClick={pictures.copy}><Copy aria-hidden />{pictures.copied ? "Copied" : "Copy Markdown"}</Button>
            </div>
            <div className="mt-2"><HideSwitches hide={hide} onHide={onHide} /></div>
            {sample ? <p className="m-0 text-label text-muted-foreground">Sample figures, invented to judge the design.</p> : null}
          </div>
        ) : null}
        <p className="m-0 flex items-center gap-1.5 text-body font-medium"><BellRing aria-hidden className="size-4 text-text-tertiary" />Year-end cue</p>
        <p className="mt-1 mb-3 text-label text-muted-foreground">{promo ? `Showing for ${promo.year}: a card in the Inbox and a row ${compact ? "in More" : "at the foot of the rail"}.` : "Mentions the year in review in the Inbox and on the rail, at the end of the year."}</p>
        <div className="flex gap-2">
          <Button size="sm" className="w-press" onClick={() => { previewPromo(year); setOpen(false); navigateTo(session, "attention"); }} data-wrapped-cue-open="">{promo ? "See it in the Inbox" : "Preview in the Inbox"}</Button>
          {promo ? <Button size="sm" variant="outline" className="w-press" onClick={dismissPromo}>Turn off</Button> : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** True once the page's fonts are in: a line measured before that was measured in another face. */
function useFontsReady(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    void document.fonts?.ready.then(() => live && setReady(true));
    return () => {
      live = false;
    };
  }, []);
  return ready;
}
