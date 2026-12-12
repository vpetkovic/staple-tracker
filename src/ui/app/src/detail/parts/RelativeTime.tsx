/**
 * A date as a person reads it, with the exact time in the tooltip.
 *
 * Renders a real `<time>`: `dateTime` carries the machine value, `title` the exact local
 * time, and the text the relative reading from `formatRelative`. It re-reads the clock
 * once a minute while mounted, so "Just now" does not stay "Just now" in a tab left open.
 */
import { useSyncExternalStore } from "react";
import { cn } from "./cn";
import { formatExact, formatRelative } from "./relative-time";

const TICK_MS = 60_000;

/*
 * ONE CLOCK FOR THE PAGE. Every reader of the time subscribes to this one minute tick rather
 * than starting a timer of its own: a drawer showing a hundred comments used to run a
 * hundred intervals. It runs only while something is subscribed and the tab is visible;
 * coming back to a hidden tab ticks at once, so nothing reads as an hour behind.
 */
const listeners = new Set<() => void>();
let clockNow = new Date();
let timer: number | undefined;

function tick(): void {
  clockNow = new Date();
  for (const listener of [...listeners]) listener();
}

function hidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

function startTicking(): void {
  if (timer === undefined && !hidden()) timer = window.setInterval(tick, TICK_MS);
}

function stopTicking(): void {
  if (timer === undefined) return;
  window.clearInterval(timer);
  timer = undefined;
}

function onVisibility(): void {
  if (hidden()) {
    stopTicking();
    return;
  }
  tick();
  startTicking();
}

export function subscribeClock(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    document.addEventListener("visibilitychange", onVisibility);
    startTicking();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    document.removeEventListener("visibilitychange", onVisibility);
    stopTicking();
  };
}

/** The clock's reading. Stale only while nothing is ticking it, and then re-read here. */
export function readClock(): Date {
  if (timer === undefined && Date.now() - clockNow.getTime() >= TICK_MS) clockNow = new Date();
  return clockNow;
}

const noSubscription = () => () => {};

/** The current time, refreshed every minute (the page's one clock) while a component that asks for it is mounted. */
export function useNow(): Date {
  return useSyncExternalStore(subscribeClock, readClock, readClock);
}

/** `useNow()` unless a fixed time is given, in which case the clock is not subscribed at all. */
function useNowOr(fixed: Date | undefined): Date {
  const live = useSyncExternalStore(fixed ? noSubscription : subscribeClock, readClock, readClock);
  return fixed ?? live;
}

export function RelativeTime({
  iso,
  now,
  timeZone,
  fallback = null,
  inSentence = false,
  className,
}: {
  iso: string | null | undefined;
  /** Injected in tests; the live clock otherwise. */
  now?: Date;
  timeZone?: string;
  /** What to render when there is no date. Nothing, by default. */
  fallback?: React.ReactNode;
  /** Mid-sentence: "started just now" rather than "started Just now". */
  inSentence?: boolean;
  className?: string;
}) {
  const at = useNowOr(now);
  const text = formatRelative(iso, { now: at, timeZone, inSentence });
  if (!text || !iso) return <>{fallback}</>;
  return (
    <time dateTime={iso} title={formatExact(iso, { timeZone }) ?? undefined} className={cn("whitespace-nowrap", className)}>
      {text}
    </time>
  );
}
