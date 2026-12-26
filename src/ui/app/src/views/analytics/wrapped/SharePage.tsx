/** SHARING: the poster and a card for each chapter, as they will be saved. Pick one; what is hidden is hidden in all of them. */
import { Copy, Download, Share } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Chapter, Hiding } from "./chapters";
import { HideSwitches } from "./HideSwitches";
import { PosterSvg } from "./PosterSvg";
import { chapterCard, summaryPoster } from "./poster";
import type { ThemeSpec } from "./themes";
import type { WrappedReport } from "./types";
import type { Pictures, Which } from "./use-pictures";

export function SharePage({ report, chapters, theme, hide, onHide, pictures }: { report: WrappedReport; chapters: readonly Chapter[]; theme: ThemeSpec; hide: Hiding; onHide: (next: Hiding) => void; pictures: Pictures }) {
  const sheets = useMemo(
    () => [{ id: "poster", name: "Poster", scene: summaryPoster(report, theme, hide) }, ...chapters.slice(1).map((chapter, index) => ({ id: chapter.id, name: chapter.name, scene: chapterCard(report, chapter, index + 1, theme, hide) }))],
    [report, chapters, theme, hide],
  );
  const [picked, setPicked] = useState("poster");
  const index = Math.max(0, sheets.findIndex((sheet) => sheet.id === picked));
  const sheet = sheets[index]!;
  const which: Which = index === 0 ? "poster" : index;
  return (
    <div className="w-share">
      <div className="w-share-grid">
        <div className="w-share-main"><PosterSvg scene={sheet.scene} id="share-main" /></div>
        <div className="flex min-w-0 flex-col gap-5">
          <div className="flex flex-col gap-3">
            <h2 className="m-0 text-heading font-semibold max-md:sr-only">{sheet.name}</h2>
            <div className="flex flex-wrap gap-2 max-md:[&>button]:flex-1">
              {pictures.canShare ? <Button className="w-press" onPointerDown={() => pictures.prepare(which)} onClick={() => pictures.share(which)} data-wrapped-share-picture=""><Share aria-hidden />Share</Button> : null}
              <Button variant={pictures.canShare ? "outline" : "default"} className="w-press" onClick={() => pictures.save(which)}><Download aria-hidden />Save PNG</Button>
              <Button variant="outline" className="w-press" onClick={pictures.copy}><Copy aria-hidden />{pictures.copied ? "Copied" : "Copy Markdown"}</Button>
            </div>
            {/* The toolbar says it aloud; here it is only seen, beside the button that was pressed. */}
            <p className="m-0 text-label text-muted-foreground">{pictures.said ? <span aria-hidden>{pictures.said}</span> : "2160 × 2700 pixels, made on this computer."}</p>
          </div>
          <HideSwitches hide={hide} onHide={onHide} />
          <section aria-label="Pictures" className="min-w-0">
            <h3 className="m-0 mb-2 text-label font-medium text-text-secondary">Pictures</h3>
            <ul role="list" className="w-share-cards m-0 list-none">
              {sheets.map((row) => (
                <li key={row.id}>
                  <button type="button" aria-pressed={row.id === sheet.id} aria-label={row.name} className="w-share-card focus-ring" onClick={() => setPicked(row.id)}>
                    <PosterSvg scene={row.scene} id={`share-${row.id}`} decorative />
                    <span className="mt-1.5 block truncate text-label text-text-secondary">{row.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
