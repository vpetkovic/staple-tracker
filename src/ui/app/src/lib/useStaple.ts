/**
 * Data plumbing: one fingerprint poll drives every refetch in the app.
 *
 * `staple ui` has no websocket and no daemon by design. GET /api/poll returns a cheap
 * change fingerprint (max event seq + issue count + max updated_at + comment count per
 * workspace); when that string changes, everything currently on screen refetches. One
 * poll for the whole page, not one per view.
 *
 * WAVE 2: use `useResource` for anything you fetch. It participates in the refresh for
 * free, and it hands AuthError up to the shell instead of swallowing it.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AuthError } from "./api";
import { pollPage } from "./update";

const POLL_INTERVAL_MS = 1500;
/**
 * A poll that has not answered by now is given up and the next one asked. Without it a
 * request lost to a network change (a phone on the tailnet waking up) hangs until the
 * browser's own timeout, minutes later, and the page stops refreshing for that long.
 */
export const POLL_TIMEOUT_MS = 8000;

// ---------------------------------------------------------------- is the server answering

/** Whether the page's data is current: the server is answering its polls, or it is not. */
export type Connection = "live" | "reconnecting";

/**
 * How long the polls must go unanswered before the page says so. Over three poll
 * intervals, so one dropped or slow poll never flashes "reconnecting".
 */
export const RECONNECTING_AFTER_MS = 5000;

/**
 * The page's polls, as the one fact the connection state needs: since when has it been
 * waiting for an answer? Set by the first attempt after an answer, cleared by the next
 * answer. A poll that fails and one that hangs count alike, and the time between polls
 * (stretched while the tab is in the background) never counts, because no attempt is open.
 */
export function createConnectionTracker() {
  let waitingSince: number | null = null;
  return {
    attempted(now: number): void {
      waitingSince ??= now;
    },
    answered(): void {
      waitingSince = null;
    },
    state(now: number): Connection {
      return waitingSince !== null && now - waitingSince >= RECONNECTING_AFTER_MS ? "reconnecting" : "live";
    },
  };
}

let connection: Connection = "live";
const connectionListeners = new Set<() => void>();

function publishConnection(next: Connection): void {
  if (next === connection) return;
  connection = next;
  for (const listener of connectionListeners) listener();
}

/** What `useConnection` reads, outside React. */
export function currentConnection(): Connection {
  return connection;
}

function subscribeConnection(listener: () => void): () => void {
  connectionListeners.add(listener);
  return () => connectionListeners.delete(listener);
}

/**
 * Is the server answering the page's polls? "reconnecting" once they have gone unanswered
 * for `RECONNECTING_AFTER_MS`, "live" again at the first answer. The counts, dots and live
 * runs on screen are the last ones heard while it says "reconnecting".
 */
export function useConnection(): Connection {
  return useSyncExternalStore(subscribeConnection, currentConnection, () => "live");
}

export interface PollingOptions {
  poll: (signal: AbortSignal) => Promise<{ fingerprint: string; clock?: number | null }>;
  /** The fingerprint the page already shows; `bump` moves it too. */
  fingerprint: { current: string | null };
  /** The 30s clock bucket reported alongside `fingerprint`; decoupled from `onChange`. */
  clock?: { current: number | null };
  /** Something changed under the page: refetch. */
  onChange: () => void;
  /** Only the elapsed/idle clock ticked while work is started: update client-side clocks without refetching. */
  onClock?: (clock: number | null) => void;
  onAuthError: (error: AuthError) => void;
}

/**
 * The page's poll loop, started; the return value stops it. One poll every
 * `POLL_INTERVAL_MS`, each given up after `POLL_TIMEOUT_MS`, and the connection state
 * (`useConnection`) kept from the answers.
 */
export function startPolling(options: PollingOptions): () => void {
  let alive = true;
  let inFlight = false;
  const tracker = createConnectionTracker();
  // One timer per unanswered stretch, armed when it starts and cleared by the next answer: a
  // poll that hangs has no answer to report itself with. Nothing runs while the server answers.
  let watch: ReturnType<typeof setTimeout> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stopWatch = () => {
    clearTimeout(watch);
    watch = undefined;
  };
  const isHidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";
  const scheduleNext = () => {
    clearTimeout(timer);
    timer = undefined;
    if (alive && !isHidden()) timer = setTimeout(tick, POLL_INTERVAL_MS);
  };
  const tick = async () => {
    if (!alive || inFlight || isHidden()) return;
    inFlight = true;
    clearTimeout(timer);
    timer = undefined;
    tracker.attempted(Date.now());
    watch ??= setTimeout(() => publishConnection("reconnecting"), RECONNECTING_AFTER_MS);
    try {
      const answer = await options.poll(AbortSignal.timeout(POLL_TIMEOUT_MS));
      const { fingerprint: next } = answer;
      if (!alive) return;
      tracker.answered();
      stopWatch();
      publishConnection("live");
      // If bootstrap went ahead without a baseline, a write since its read would
      // otherwise disappear into the first successful poll. Refresh once then too.
      if (options.fingerprint.current !== next) options.onChange();
      options.fingerprint.current = next;
      if (options.clock !== undefined) {
        const nextClock = answer.clock ?? null;
        if (options.clock.current !== nextClock) {
          options.clock.current = nextClock;
          options.onClock?.(nextClock);
        }
      }
    } catch (error) {
      if (error instanceof AuthError) {
        // Signed out, not out of reach: the token screen takes over and polling stops,
        // because every subsequent tick would fail the same way.
        stopWatch();
        options.onAuthError(error);
        return;
      }
      // Anything else is the server being briefly busy, or out of reach. Try again next
      // tick; the tracker decides when it has been long enough to say so.
      if (alive && !isHidden()) publishConnection(tracker.state(Date.now()));
    } finally {
      inFlight = false;
    }
    scheduleNext();
  };
  const onVisibilityChange = () => {
    if (!alive) return;
    if (isHidden()) {
      clearTimeout(timer);
      timer = undefined;
      tracker.answered();
      stopWatch();
      return;
    }
    // Tab became visible again: poll immediately so changes made while backgrounded appear right away.
    void tick();
  };
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  scheduleNext();
  return () => {
    alive = false;
    clearTimeout(timer);
    stopWatch();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    // The state is the page's, not this loop's: a page that polls again starts from "live".
    publishConnection("live");
  };
}

/**
 * A write on this page refreshes it once: the fingerprint is read and adopted as the baseline,
 * then the page refetches. The poll can land between the write and that read; it has then
 * seen the new fingerprint and refetched already, so a second refetch is skipped. A write that
 * left the fingerprint where it was still refetches, and so does a failed read.
 */
export function refreshAfterWrite(
  fingerprint: { current: string | null },
  read: () => Promise<{ fingerprint: string }>,
  advance: () => void,
): Promise<void> {
  const shown = fingerprint.current;
  return read().then(
    ({ fingerprint: next }) => {
      if (next !== shown && next === fingerprint.current) return;
      fingerprint.current = next;
      advance();
    },
    () => advance(),
  );
}

/**
 * How long the first bootstrap waits for the baseline. A read lost to a network change (a phone on
 * the tailnet) must not hold the page on its loading screen: past this, the bootstrap goes ahead
 * and the first successful poll refreshes it.
 */
export const BASELINE_TIMEOUT_MS = 2000;

/**
 * Read the fingerprint before the first bootstrap so the next poll can skip a refetch
 * if nothing changed. Pass a refused token on to the bootstrap. Any other failure or
 * timeout leaves the baseline unset, so the next successful poll refetches.
 */
export async function takeBaseline(
  fingerprint: { current: string | null },
  read: (signal?: AbortSignal) => Promise<{ fingerprint: string; clock?: number | null }>,
  signal?: AbortSignal,
  clock?: { current: number | null },
): Promise<void> {
  if (fingerprint.current !== null) return;
  const controller = new AbortController();
  const stop = () => controller.abort(signal?.reason);
  if (signal?.aborted) stop();
  signal?.addEventListener("abort", stop, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, BASELINE_TIMEOUT_MS);
  });
  try {
    const answer = await Promise.race([read(controller.signal), timedOut]);
    if (answer) {
      fingerprint.current ??= answer.fingerprint;
      if (clock && clock.current === null && answer.clock !== undefined) clock.current = answer.clock;
    }
  } catch (error) {
    if (error instanceof AuthError) throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

/**
 * Child resource effects start their reads before the shell's effect commits the version.
 * An intervening poll supersedes those reads, so only the latest batch can unlock a write.
 * The tracker lives with one shell, and an ordinary poll has no waiters.
 */
export function createRefreshTracker() {
  let version = 0;
  let settled = 0;
  let reads: Promise<unknown>[] | undefined;
  const waiters = new Set<() => void>();
  return {
    advance() {
      reads = [];
      return ++version;
    },
    track(read: Promise<unknown>) {
      reads?.push(read);
    },
    commit(current: number) {
      if (current !== version || !reads) return;
      const batch = reads;
      reads = undefined;
      void Promise.allSettled(batch).then(() => {
        if (current !== version) return;
        settled = current;
        for (const finish of waiters) finish();
      });
    },
    wait(): Promise<void> {
      if (settled === version) return Promise.resolve();
      return new Promise(resolve => {
        const finish = () => {
          clearTimeout(timer);
          waiters.delete(finish);
          resolve();
        };
        const timer = setTimeout(finish, POLL_TIMEOUT_MS);
        waiters.add(finish);
      });
    },
  };
}

export const RefreshContext = createContext<((read: Promise<unknown>) => void) | null>(null);

/**
 * Ticks whenever the workspace data changed under us. Also exposes a manual bump, so a
 * write can refresh immediately instead of waiting up to a poll interval for its own
 * change to come back around.
 */
export function useDataVersion(onAuthError: (error: AuthError) => void): {
  version: number;
  /** 30s server clock bucket while work is started, else null. Advances without bumping `version`. */
  clock: number | null;
  bump: () => Promise<void>;
  track: (read: Promise<unknown>) => void;
  /** Read the poll's baseline if there is none yet (`takeBaseline`): the page's first bootstrap waits on it. */
  baseline: (signal?: AbortSignal) => Promise<void>;
} {
  const [version, setVersion] = useState(0);
  const [clock, setClock] = useState<number | null>(null);
  const fingerprint = useRef<string | null>(null);
  const clockRef = useRef<number | null>(null);
  const authRef = useRef(onAuthError);
  authRef.current = onAuthError;

  const [tracker] = useState(createRefreshTracker);
  const advance = useCallback(() => setVersion(tracker.advance()), [tracker]);
  useEffect(() => tracker.commit(version), [tracker, version]);

  /**
   * A write on this page refreshes it, once (refreshAfterWrite): the write also moved the
   * fingerprint, and the poll must not refetch for it a second time.
   */
  const bump = useCallback(async () => {
    await refreshAfterWrite(fingerprint, () => pollPage(AbortSignal.timeout(POLL_TIMEOUT_MS)), advance);
    await tracker.wait();
  }, [advance, tracker]);

  useEffect(
    () =>
      startPolling({
        poll: pollPage,
        fingerprint,
        clock: clockRef,
        onChange: advance,
        onClock: setClock,
        onAuthError: (error) => authRef.current(error),
      }),
    [advance],
  );

  const baseline = useCallback((signal?: AbortSignal) => takeBaseline(fingerprint, pollPage, signal, clockRef), []);

  return { version, clock, bump, baseline, track: tracker.track };
}

export interface Resource<T> {
  data: T | undefined;
  error: Error | undefined;
  /** True until the first answer for this scope — a poll-driven refetch must not blank the view. */
  loading: boolean;
  reload: () => void;
}

/** What a read holds, and which scope it was answered for. */
export interface HeldRead<T> {
  data: T | undefined;
  error: Error | undefined;
  loading: boolean;
  /** The scope the held answer was asked for. */
  answered: string | undefined;
}

/**
 * The held read as the page may show it. An answer for another scope (the workspace the page
 * was on before) is not this scope's answer: the page is loading, and shows neither the old
 * rows nor the old empty state while the new ones are read. A refetch in the same scope (a poll)
 * keeps what is held.
 */
export function readFor<T>(held: HeldRead<T>, scope: string | undefined): Pick<Resource<T>, "data" | "error" | "loading"> {
  if (held.answered !== scope) return { data: undefined, error: undefined, loading: true };
  return { data: held.data, error: held.error, loading: held.loading };
}

/** For JSON responses only. Object insertion order is immaterial, array order is not. */
export function deepEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) {
      if (!deepEqual(left[i], right[i])) return false;
    }
    return true;
  }
  if (Array.isArray(right)) return false;
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  let countA = 0;
  for (const key in a) {
    if (!Object.hasOwn(a, key)) continue;
    countA += 1;
    if (!Object.hasOwn(b, key) || !deepEqual(a[key], b[key])) return false;
  }
  let countB = 0;
  for (const key in b) {
    if (Object.hasOwn(b, key)) countB += 1;
  }
  return countA === countB;
}

export function resourceAnswer<T>(
  prev: HeldRead<T>,
  next: T,
  scope: string | undefined,
  stable: boolean,
  reconcile?: (prev: T | undefined, next: T) => T,
): HeldRead<T> {
  const resolved = prev.answered === scope && reconcile ? reconcile(prev.data, next) : next;
  const same = prev.answered === scope && (prev.data === resolved || (stable && deepEqual(prev.data, resolved)));
  if (same && !prev.loading && !prev.error) return prev;
  return { data: same ? prev.data : resolved, error: undefined, loading: false, answered: scope };
}

/**
 * Fetch-on-mount, refetch-on-deps, refetch-on-data-version.
 *
 * `scope` names what the read is about (a workspace slug, say) when the page that shows it
 * stays mounted across a change of it: an answer held for another scope reads as loading
 * (`readFor`). Without it, every deps change keeps the last answer until the next one lands.
 *
 * Deliberately small: this is a local tool talking to loopback SQLite, so there is no
 * cache to invalidate and no request to dedupe. If wave 2 needs more than this, reach
 * for a real query library rather than growing this into one.
 */
export function useResource<T>(
  load: (signal?: AbortSignal) => Promise<T>,
  deps: readonly unknown[],
  onAuthError: (error: AuthError) => void,
  scope?: string,
  wait = false,
  { stable = false, reconcile }: { stable?: boolean; reconcile?: (prev: T | undefined, next: T) => T } = {},
): Resource<T> {
  const track = useContext(RefreshContext);
  // One state, so an answer and the scope it was asked for are always written together.
  const [held, setHeld] = useState<HeldRead<T>>({ data: undefined, error: undefined, loading: true, answered: scope });
  const [nonce, setNonce] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const authRef = useRef(onAuthError);
  authRef.current = onAuthError;
  const reconcileRef = useRef(reconcile);
  reconcileRef.current = reconcile;

  useEffect(() => {
    if (wait) return;
    let alive = true;
    const controller = new AbortController();
    const read = loadRef.current(controller.signal).then(
      (next) => {
        if (!alive) return;
        setHeld(prev => resourceAnswer(prev, next, scope, stable, reconcileRef.current));
      },
      (caught: unknown) => {
        if (!alive || controller.signal.aborted) return;
        if (caught instanceof AuthError) {
          // Signed out: the token screen takes over, and nothing is answered for this scope. Marking
          // it answered would hand another scope's held rows to this one.
          authRef.current(caught);
          return;
        }
        const error = caught instanceof Error ? caught : new Error(String(caught));
        // A failed refetch keeps rows only when they were read for this same scope.
        setHeld((prev) => ({ data: prev.answered === scope ? prev.data : undefined, error, loading: false, answered: scope }));
      },
    );
    track?.(read);
    return () => {
      alive = false;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce, wait]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  // One object per answer, so a consumer that depends on the resource (a context value, a
  // memo) is not woken by a render that changed nothing about it.
  return useMemo(() => ({ ...readFor(held, scope), reload }), [held, scope, reload]);
}
