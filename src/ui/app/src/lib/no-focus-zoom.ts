/**
 * NO ZOOM WHEN A FIELD TAKES FOCUS.
 *
 * iOS Safari zooms the whole page in when a text field smaller than 16px takes focus, and does
 * not zoom back out. Staple's fields keep their desk size on a phone (13px), so every field
 * would do it. The fix is the viewport's `maximum-scale=1`, which on iOS stops that automatic
 * zoom and nothing else: pinching to zoom still works there, because iOS ignores the limit for
 * the person's own gesture.
 *
 * It is set ONLY on iOS. On Android the same limit would switch pinch-zoom off, and Android does
 * not zoom on focus in the first place.
 */

/** iPhone, iPod, and iPad (which calls itself a Mac but has a touch screen). */
export function isIos(nav: Pick<Navigator, "userAgent" | "platform" | "maxTouchPoints">): boolean {
  return /iP(hone|od|ad)/.test(nav.userAgent) || (nav.platform === "MacIntel" && nav.maxTouchPoints > 1);
}

/** The viewport content with the automatic zoom off; unchanged when it already says so. */
export function withoutFocusZoom(content: string): string {
  return /maximum-scale\s*=/.test(content) ? content : `${content}, maximum-scale=1`;
}

/** Call once at start-up. A page with no viewport tag, or not on iOS, is left alone. */
export function preventFocusZoom(doc: Document = document, nav: Navigator = navigator): void {
  if (!isIos(nav)) return;
  const viewport = doc.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (viewport) viewport.content = withoutFocusZoom(viewport.content);
}
