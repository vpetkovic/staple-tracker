/**
 * MOUNT POINT: the source review ("See what changed", DESIGN-SPEC §4.10), over any page.
 *
 * The address is the open flag (lib/session-url.ts `readReviewUrl`), as it is for Settings:
 *
 *   a "See what changed" button  pushes ONE history entry carrying `?review=…&to=…&for=…`;
 *   Review r3 inside the dialog  replaces that entry, so Back still means "the page I was on";
 *   Back / Forward               re-read the address, which closes or reopens the review.
 *
 * Closing with the X or Escape pops the entry this mount pushed. A review that arrived with the
 * address (a link, a reload) pushed nothing, so its parameters are stripped in place instead.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  leaveOverlays,
  overlayEntryIsOpen,
  popOverlay,
  pushOverlayEntry,
  replaceUrl,
  whenHistoryIsFree,
} from "@/lib/back-to-close";
import { lazyNamed } from "@/lib/lazy";
import { readReviewUrl, withReviewRequest, type ReviewRequest } from "@/lib/session-url";
import { onOpenSourceReview } from "@/lib/shell-events";

const SourceReviewChunk = lazyNamed(() => import("./SourceReview"), "SourceReview");
const SourceReview = SourceReviewChunk.Component;
if (typeof window !== "undefined" && readReviewUrl(window.location.search) !== null) void SourceReviewChunk.preload().catch(() => {});

export function SourceReviewMount() {
  const [request, setRequest] = useState<ReviewRequest | null>(() =>
    typeof window === "undefined" ? null : readReviewUrl(window.location.search));
  /** The overlay entry this mount pushed, or null after an arrival with the address. */
  const entry = useRef<string | null>(null);

  useEffect(
    () =>
      onOpenSourceReview((next) => {
        whenHistoryIsFree(() => {
          // Already open: point the open review at the new request without another Back step.
          if (readReviewUrl(window.location.search)) replaceUrl(withReviewRequest(window.location.href, next));
          else entry.current = pushOverlayEntry(withReviewRequest(window.location.href, next));
          setRequest(next);
        });
      }),
    [],
  );

  useEffect(() => {
    const onPop = () => setRequest(readReviewUrl(window.location.search));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  /** Review r3, or a new selection: the same entry, the new address. */
  const repoint = useCallback((next: ReviewRequest) => {
    replaceUrl(withReviewRequest(window.location.href, next));
    setRequest(next);
  }, []);

  const close = useCallback(() => {
    const ours = entry.current;
    entry.current = null;
    if (ours !== null && overlayEntryIsOpen(ours)) {
      popOverlay(ours);
      setRequest(null);
      return;
    }
    leaveOverlays(() => {
      replaceUrl(withReviewRequest(window.location.href, null));
      setRequest(null);
    });
  }, []);

  if (!request) return null;
  return <SourceReview key={request.source} request={request} onRequest={repoint} close={close} />;
}
