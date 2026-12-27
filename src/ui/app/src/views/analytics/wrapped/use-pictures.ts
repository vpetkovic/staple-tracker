/**
 * The pictures of the year and what can be done with them: share, save, and the Markdown beside
 * them. One place, so the Story, the Wall, the share page and the phone's menu do and say the same.
 *
 * `prepare` starts painting when a finger goes down on Share, so the picture is ready when it comes
 * up and the share sheet opens within the press (`share.ts`).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { toMarkdown, type Chapter, type Hiding } from "./chapters";
import { chapterCard, type Scene } from "./poster";
import { copyText, download, posterPng } from "./poster-export";
import { canShareFiles, captionOf, shareImage, type Handed } from "./share";
import type { ThemeSpec } from "./themes";
import type { WrappedReport } from "./types";

/** A chapter by its place, or the year on one sheet. The cover's picture is the poster. */
export type Which = number | "poster";

export interface Pictures {
  /** This browser opens the system's share sheet with a file. */
  readonly canShare: boolean;
  readonly prepare: (which: Which) => void;
  readonly share: (which: Which) => void;
  readonly save: (which: Which) => void;
  readonly copy: () => void;
  /** What just happened, for a moment. */
  readonly said: string | null;
  readonly copied: boolean;
}

const SAID: Readonly<Record<Handed, string | null>> = { shared: "Shared", closed: null, saved: "Picture saved", refused: "The share sheet did not open, so the picture was saved" };
const SAID_MS = 3200;

export function usePictures({ report, chapters, theme, hide, poster }: { report: WrappedReport; chapters: readonly Chapter[]; theme: ThemeSpec; hide: Hiding; poster: Scene }): Pictures {
  const [canShare] = useState(() => canShareFiles());
  const [said, setSaid] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (said === null) return;
    const timer = window.setTimeout(() => {
      setSaid(null);
      setCopied(false);
    }, SAID_MS);
    return () => window.clearTimeout(timer);
  }, [said]);

  // The picture painted on the way down, for the press it was painted for and no other.
  const ready = useRef<{ which: Which; picture: Promise<Blob> } | null>(null);
  useEffect(() => {
    ready.current = null;
  }, [report, chapters, theme, hide, poster]);

  const chapterOf = useCallback((which: Which): Chapter | null => (which === "poster" || which === 0 ? null : (chapters[which] ?? null)), [chapters]);
  const paint = useCallback((which: Which): Promise<Blob> => {
    const chapter = chapterOf(which);
    return posterPng(chapter ? chapterCard(report, chapter, which as number, theme, hide) : poster);
  }, [report, theme, hide, poster, chapterOf]);

  const prepare = useCallback((which: Which) => {
    const picture = paint(which);
    // Whoever takes it reports a failure; a press that never lands has nobody to tell.
    picture.catch(() => {});
    ready.current = { which, picture };
  }, [paint]);
  const take = useCallback((which: Which): Promise<Blob> => {
    const waiting = ready.current;
    ready.current = null;
    return waiting?.which === which ? waiting.picture : paint(which);
  }, [paint]);

  const fail = (error: unknown) => setSaid(error instanceof Error ? error.message : "The picture could not be made.");
  const share = useCallback((which: Which) => void take(which).then((picture) => shareImage(picture, captionOf(report, chapterOf(which), hide))).then((handed) => setSaid(SAID[handed]), fail), [take, report, chapterOf, hide]);
  const save = useCallback((which: Which) => void take(which).then((picture) => {
    download(picture, captionOf(report, chapterOf(which), hide).name);
    setSaid(SAID.saved);
  }, fail), [take, report, chapterOf, hide]);
  const copy = useCallback(() => void copyText(toMarkdown(report, chapters, hide)).then(() => {
    setCopied(true);
    setSaid("Markdown copied");
  }, fail), [report, chapters, hide]);

  return { canShare, prepare, share, save, copy, said, copied };
}
