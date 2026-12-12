/**
 * A storage write that waits for the value to settle.
 *
 * `localStorage` is synchronous: every write serialises its value and blocks the main thread.
 * Writing on every keystroke of a search, or every frame of a scroll, spends that on values
 * nobody will read back. The last write asked for runs once the asking stops for `ms`, and
 * always before the component unmounts or the page goes away, so nothing asked for is lost.
 */
import { useCallback, useEffect, useRef } from "react";

export function useDeferredWrite(ms: number): (write: () => void) => void {
  const pending = useRef<(() => void) | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    const write = pending.current;
    pending.current = null;
    write?.();
  }, []);

  useEffect(() => {
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [flush]);

  return useCallback(
    (write: () => void) => {
      pending.current = write;
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(flush, ms);
    },
    [flush, ms],
  );
}
