/**
 * THE STORY: one chapter at a time on a stage that never changes size, so the figure stays on the
 * same line from slide to slide. Left and Right turn it, Home and End jump, a swipe turns it on a
 * phone, and Play turns it every few seconds. The last page is the poster and what to do with it.
 *
 * The keys work wherever the focus is on this page, except inside something that uses them itself
 * (a chart, the tabs, a menu, a field).
 */
import { ArrowLeft, ArrowRight, Copy, Download, LayoutGrid, Maximize2, Pause, Play, Share, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useBackToClose } from "@/lib/back-to-close";
import { ChapterFace } from "./ChapterFace";
import type { Chapter } from "./chapters";
import { PosterSvg } from "./PosterSvg";
import type { Scene } from "./poster";
import { wear, type ThemeSpec } from "./themes";
import type { Pictures } from "./use-pictures";

const BEAT_MS = 6500;
const SWIPE = 44;

interface StoryProps {
  readonly pictures: Pictures;
  readonly onWall: () => void;
  readonly chapters: readonly Chapter[];
  readonly theme: ThemeSpec;
  readonly poster: Scene;
  readonly at: number;
  readonly onTurn: (next: number) => void;
  readonly title: string;
}

/** The key's turn from a page, or null when it is not one of the Story's. */
export function turnKey(key: string, at: number, pages: number): number | null {
  if (key === "ArrowRight") return Math.min(pages - 1, at + 1);
  if (key === "ArrowLeft") return Math.max(0, at - 1);
  if (key === "Home") return 0;
  if (key === "End") return pages - 1;
  return null;
}
const OWN_KEYS = 'input, textarea, select, [contenteditable], [role="tablist"], [role="menu"], [role="listbox"], [role="img"][tabindex]';

export function StoryDeck(props: StoryProps) {
  const [full, setFull] = useState(false);
  const close = useCallback(() => setFull(false), []);
  // The phone's Back leaves the full screen, not the page.
  useBackToClose(full, close);
  return (
    <>
      <Stage {...props} full={false} hidden={full} onFull={() => setFull(true)} />
      <Dialog open={full} onOpenChange={setFull}>
        {/* The house dialog, opened out to the edges: the theme's own ground covers it. */}
        <DialogContent
          showCloseButton={false}
          aria-describedby={undefined}
          // The page itself takes the focus, not the first step of the progress bar.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
          }}
          {...wear(props.theme, { background: "var(--w-bg)" })}
          className="top-0 left-0 flex h-dvh w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none border-0 p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] shadow-none sm:max-w-none md:top-0 md:translate-y-0"
        >
          <DialogTitle className="sr-only">{props.title}</DialogTitle>
          <Stage {...props} full hidden={false} onFull={close} />
        </DialogContent>
      </Dialog>
    </>
  );
}

function Stage({ chapters, theme, poster, at, onTurn, title, pictures, onWall, full, hidden, onFull }: StoryProps & { full: boolean; hidden: boolean; onFull: () => void }) {
  const pages = chapters.length + 1;
  const page = Math.min(at, pages - 1);
  const chapter = chapters[page];
  const last = page === pages - 1;
  const [playing, setPlaying] = useState(false);
  const [way, setWay] = useState<"on" | "back">("on");
  const turn = useCallback(
    (next: number) => {
      setWay(next < page ? "back" : "on");
      onTurn(Math.max(0, Math.min(pages - 1, next)));
    },
    [onTurn, page, pages],
  );

  useEffect(() => {
    if (hidden) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(OWN_KEYS)) return;
      // Another dialog is open over the page: its keys are its own.
      if (!full && document.querySelector('[role="dialog"]')) return;
      const next = turnKey(event.key, page, pages);
      if (next === null) return;
      event.preventDefault();
      setPlaying(false);
      turn(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hidden, full, page, pages, turn]);

  useEffect(() => {
    if (!playing || hidden) return;
    if (last) {
      setPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => turn(page + 1), BEAT_MS);
    return () => window.clearTimeout(timer);
  }, [playing, hidden, last, page, turn]);

  // The slide scrolls when a small window cannot hold it: each page starts at its top.
  const slide = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (slide.current) slide.current.scrollTop = 0;
  }, [page]);

  const touch = useRef<{ x: number; y: number } | null>(null);
  const name = chapter?.name ?? "The poster";
  return (
    <section
      aria-roledescription="carousel"
      aria-label={title}
      {...wear(theme, { "--w-beat": `${BEAT_MS}ms` })}
      data-story-page={page}
      className="w-stage"
      onTouchStart={(event) => {
        const point = event.touches[0];
        touch.current = event.touches.length === 1 && point ? { x: point.clientX, y: point.clientY } : null;
      }}
      onTouchEnd={(event) => {
        const from = touch.current;
        const point = event.changedTouches[0];
        touch.current = null;
        if (!from || !point) return;
        const [x, y] = [point.clientX - from.x, point.clientY - from.y];
        if (Math.abs(x) < SWIPE || Math.abs(x) < Math.abs(y) * 1.5) return;
        setPlaying(false);
        turn(page + (x < 0 ? 1 : -1));
      }}
    >
      <div aria-hidden className="w-stage-ground" />
      <div className="w-progress" role="group" aria-label="Chapters">
        {[...chapters.map((row) => row.name), "The poster"].map((label, index) => (
          <button key={label} type="button" aria-label={`${index + 1}. ${label}`} title={label} aria-current={index === page ? "step" : undefined} data-past={index < page ? "" : undefined} data-playing={playing && index === page ? "" : undefined} className="focus-ring" onClick={() => { setPlaying(false); turn(index); }}>
            <span />
          </button>
        ))}
      </div>
      <div ref={slide} role="group" aria-roledescription="slide" aria-label={`${page + 1} of ${pages}: ${name}`} className="w-slide" data-way={way} key={page}>
        {chapter ? (
          <ChapterFace chapter={chapter} index={page} count />
        ) : (
          <div className="w-finale">
            <PosterSvg scene={poster} id={full ? "finale-full" : "finale"} />
            <div className="w-finale-words">
              <h2>The year on one sheet.</h2>
              <p>Save it as a picture, or copy the figures as Markdown. Both are made on this computer and go nowhere on their own.</p>
              <div className="w-finale-actions">
                {pictures.canShare ? <button type="button" className="w-key w-key-solid focus-ring" onPointerDown={() => pictures.prepare("poster")} onClick={() => pictures.share("poster")}><Share aria-hidden />Share</button> : null}
                <button type="button" className={pictures.canShare ? "w-key focus-ring" : "w-key w-key-solid focus-ring"} onClick={() => pictures.save("poster")}><Download aria-hidden />Save PNG</button>
                <button type="button" className="w-key w-finale-copy focus-ring" onClick={pictures.copy}><Copy aria-hidden />{pictures.copied ? "Copied" : "Copy Markdown"}</button>
                {full ? null : <button type="button" className="w-key w-finale-wall focus-ring" onClick={onWall}><LayoutGrid aria-hidden />See it all</button>}
              </div>
            </div>
          </div>
        )}
      </div>
      <p className="sr-only" aria-live={playing ? "off" : "polite"}>{chapter ? `${chapter.kicker}: ${chapter.hero} ${chapter.unit}. ${chapter.headline}` : poster.title}</p>
      {/* What a press did. In the full screen this is the page's only voice; on the page the lens says it. */}
      {full ? <p role="status" className="w-said" data-shown={pictures.said ? "" : undefined}>{pictures.said ?? ""}</p> : null}
      <div className="w-controls">
        <button type="button" className="w-key focus-ring" aria-label="Previous chapter" disabled={page === 0} onClick={() => { setPlaying(false); turn(page - 1); }}><ArrowLeft aria-hidden /></button>
        <button type="button" className="w-key focus-ring" aria-label="Next chapter" disabled={last} onClick={() => { setPlaying(false); turn(page + 1); }}><ArrowRight aria-hidden /></button>
        <button type="button" className="w-key focus-ring" aria-label={playing ? "Pause" : "Play"} onClick={() => { if (last) turn(0); setPlaying(!playing); }}>{playing ? <Pause aria-hidden /> : <Play aria-hidden />}</button>
        <span className="w-controls-name"><strong>{page + 1}</strong> of {pages} · {name}</span>
        <span className="ml-auto flex items-center gap-1">
          {chapter && pictures.canShare ? <button type="button" className="w-key focus-ring" aria-label={`Share “${name}”`} title="Share this chapter" onPointerDown={() => pictures.prepare(page)} onClick={() => pictures.share(page)} data-story-share=""><Share aria-hidden /></button> : null}
          {chapter ? <button type="button" className="w-key focus-ring" aria-label={`Save “${name}” as a picture`} title="Save this chapter as a picture" onClick={() => pictures.save(page)}><Download aria-hidden /></button> : null}
          <button type="button" className="w-key focus-ring" aria-label={full ? "Leave full screen" : "Full screen"} title={full ? "Leave full screen" : "Full screen"} onClick={onFull}>{full ? <X aria-hidden /> : <Maximize2 aria-hidden />}</button>
        </span>
      </div>
    </section>
  );
}
