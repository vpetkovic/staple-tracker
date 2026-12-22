import { useEffect, useState, type RefObject } from "react";

/** Place the sentinel immediately after the title, inside the detail scroller. */
export function useHeaderOutOfView(scrollerRef: RefObject<HTMLElement | null>) {
  const [sentinel, sentinelRef] = useState<HTMLDivElement | null>(null);
  const [outOfView, setOutOfView] = useState(false);
  useEffect(() => {
    const root = scrollerRef.current;
    setOutOfView(false);
    if (!sentinel || !root || typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry) setOutOfView(!entry.isIntersecting && entry.boundingClientRect.bottom <= (entry.rootBounds?.top ?? root.getBoundingClientRect().top));
    }, { root });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [scrollerRef, sentinel]);
  return { sentinelRef, outOfView };
}
