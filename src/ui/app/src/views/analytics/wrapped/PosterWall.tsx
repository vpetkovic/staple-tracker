/** THE WALL: every chapter at once, in rows that always fill the width, however many chapters the year has. */
import { Download, Share } from "lucide-react";
import type { CSSProperties } from "react";
import { formatDayRange } from "@/components/analytics/format";
import { ChapterFace } from "./ChapterFace";
import { colophon, type Chapter } from "./chapters";
import { wear, type ThemeSpec } from "./themes";
import type { WrappedReport } from "./types";
import type { Pictures } from "./use-pictures";

/** Pictures that need room take the wide side of a row. */
const WIDE = new Set(["columns", "calendar", "heat", "shift", "lanes"]);

/**
 * How many of twelve columns each tile takes. The first is the masthead and takes them all; the
 * rest go two or three to a row, and every row adds up to twelve.
 */
export function tileSpans(chapters: readonly Pick<Chapter, "visual">[]): number[] {
  const spans: number[] = [12];
  const wide = (index: number): boolean => WIDE.has(chapters[index]!.visual.kind);
  let index = 1;
  while (index < chapters.length) {
    const left = chapters.length - index;
    if (left === 1) {
      spans.push(12);
      index += 1;
    } else if (left !== 4 && left >= 3 && !wide(index) && !wide(index + 1) && !wide(index + 2)) {
      spans.push(4, 4, 4);
      index += 3;
    } else {
      spans.push(...(wide(index) === wide(index + 1) ? [6, 6] : wide(index) ? [7, 5] : [5, 7]));
      index += 2;
    }
  }
  return spans;
}

export function PosterWall({ report, chapters, theme, pictures, phone = false }: { report: WrappedReport; chapters: readonly Chapter[]; theme: ThemeSpec; pictures: Pictures; phone?: boolean }) {
  const spans = tileSpans(chapters);
  // On a phone the picture is on its way to another app; at a desk it is on its way to a folder.
  const share = phone && pictures.canShare;
  return (
    <div className="w-wall" {...wear(theme)}>
      <div className="w-wall-grid">
        {chapters.map((chapter, index) => (
          <article key={chapter.id} aria-label={chapter.name} className={index === 0 ? "w-tile w-tile-cover" : "w-tile"} data-last-odd={index === chapters.length - 1 && index % 2 === 1 ? "" : undefined} data-tone={(index % 6) + 1} style={{ "--w-span": spans[index] } as CSSProperties}>
            <ChapterFace chapter={chapter} index={index} compact />
            <button type="button" className="w-key w-tile-save focus-ring" aria-label={share ? `Share “${chapter.name}”` : `Save “${chapter.name}” as a picture`} title={share ? "Share" : "Save as a picture"} onPointerDown={share ? () => pictures.prepare(index) : undefined} onClick={() => (share ? pictures.share : pictures.save)(index)}>{share ? <Share aria-hidden /> : <Download aria-hidden />}</button>
          </article>
        ))}
        <footer className="w-wall-foot">
          <strong>{colophon(report.year)}</strong>
          <span>{formatDayRange(report.period.from, report.period.to)}{report.period.complete ? "" : ", so far"}</span>
        </footer>
      </div>
    </div>
  );
}
