/**
 * WHERE THIS COMPUTER'S STAPLE IS IN AN UPDATE, held once for the page.
 *
 * Two things feed it. Every answer to the page's poll carries `runtime` (the build that answered,
 * and the update's state), which costs nothing extra. The rest (`GET /api/update`: versions, notes,
 * skills, history) reads files on the server and is asked for only when `runtime` moved, after a
 * write here, or when a surface first needs it. Neither ever makes the server use the network.
 *
 * ── A TAB NEVER OUTLIVES ITS RUNTIME ─────────────────────────────────────────────────
 *
 * The first build heard is the one this page was loaded from. When a later poll is answered by
 * another (an update here, `staple install` in a terminal, a rollback), the page reloads onto it.
 * The page deliberately does not ask `/api/health` while a server is coming back: until that
 * route has been answered the new server opens no database, and the first to ask should be the
 * updater, which can still go back. The poll is refused for that moment and then answers.
 *
 * ── UPDATING IS NOT RECONNECTING ─────────────────────────────────────────────────────
 *
 * A server that is about to restart for an update says so on the poll before it goes. `restart`
 * holds that until an answer says otherwise, so while nobody answers the page shows the Updating
 * overlay and the rail says nothing about reconnecting.
 */
import { useEffect, useSyncExternalStore } from "react";
import { answerUpdateChecks, applyUpdate, checkForUpdate, getPoll, getUpdateProgress, getUpdateStatus, saveUpdateConfig } from "./api";
import { describeRefusal } from "./refusal";
import type { Poll } from "./types";
import type { RuntimePoll, UpdateApplyRequest, UpdateChannel, UpdateProgress, UpdateState, UpdateStatus } from "./update-types";

export interface RestartView {
  /** The runtime being started. */
  targetVersion: string | null;
  /** The runtime this page was loaded from. */
  fromVersion: string;
  /** When this page first heard of it, by its own clock. */
  since: number;
}

export interface UpdateView {
  runtime: RuntimePoll | null;
  status: UpdateStatus | null;
  progress: UpdateProgress | null;
  /** The newest state heard, from either source. Null until one has answered. */
  state: UpdateState | null;
  /** The server is restarting for an update: the page is covered until it answers again. */
  restart: RestartView | null;
  /** The update this page started, if it did. Any other is only watched. */
  startedHere: string | null;
  /** When the running update began, as far as this page knows. */
  jobStartedAt: number | null;
  checking: boolean;
  /** Why the last "Check now" got no answer. */
  checkProblem: string | null;
}

const EMPTY: UpdateView = {
  runtime: null, status: null, progress: null, state: null, restart: null, startedHere: null, jobStartedAt: null, checking: false, checkProblem: null,
};

const PROGRESS_EVERY_MS = 1000;
/** Waiting can last until a window at night, and only the runs it waits on change. */
const WAITING_EVERY_MS = 5000;
/** A newer release than the one already offered changes nothing on the poll. */
const STATUS_STALE_MS = 30 * 60_000;

/** The states in which the runner writes progress. */
export const ACTIVE_STATES: ReadonlySet<UpdateState> = new Set(["downloading", "preparing", "switching", "restarting", "checking_health"]);

let view = EMPTY;
const listeners = new Set<() => void>();
let booted: Pick<RuntimePoll, "version" | "commit"> | null = null;
let heard = "";
let reads = 0;
let loading = false;
let loadedAt = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

function publish(next: Partial<UpdateView>): void {
  view = { ...view, ...next };
  for (const listener of listeners) listener();
}

export const updateView = (): UpdateView => view;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Start again from nothing, or from `next`: a test's way to stand a page in a state. */
export function resetUpdateStore(next: Partial<UpdateView> = {}): void {
  clearTimeout(timer);
  timer = undefined;
  booted = null;
  heard = "";
  reads += 1;
  loading = false;
  loadedAt = 0;
  view = EMPTY;
  publish(next);
}

/**
 * Whether this answer means the page is about to lose its server. A server already on the selected
 * runtime has been through it: the others still restarting are not this page's.
 */
export function restartIsUnderWay(runtime: RuntimePoll): boolean {
  if (runtime.restartAnnounced !== null || runtime.state === "switching") return true;
  if (runtime.state !== "restarting" && runtime.state !== "checking_health") return false;
  return runtime.selectedVersion !== runtime.version || (runtime.selectedCommit !== null && runtime.commit !== null && runtime.selectedCommit !== runtime.commit);
}

/** What one poll answer says about updates. Returns whether the page is reloading. */
export function observePoll(poll: Pick<Poll, "runtime">, now = Date.now()): boolean {
  const { runtime } = poll;
  if (!runtime) return false;
  const build = { version: runtime.version, commit: runtime.commit };
  booted ??= build;
  if (booted.version !== build.version || booted.commit !== build.commit) {
    // Once: the next answer would find the same difference before the browser has left the page.
    booted = build;
    window.location.reload();
    return true;
  }
  const key = JSON.stringify(runtime);
  if (key === heard) {
    if (loadedAt > 0 && now - loadedAt > STATUS_STALE_MS) void loadUpdateStatus();
    return false;
  }
  heard = key;
  const restart = restartIsUnderWay(runtime)
    ? {
        targetVersion: runtime.restartAnnounced?.targetVersion ?? view.progress?.targetVersion ?? runtime.selectedVersion,
        fromVersion: runtime.version,
        since: view.restart?.since ?? now,
      }
    : null;
  publish({ runtime, state: runtime.state, restart });
  // While it is going away the server has better things to do than read every skill and version.
  if (!restart) void loadUpdateStatus();
  watchProgress();
  return false;
}

/** The page's poll, with what it says about updates taken note of. */
export const pollPage = (signal?: AbortSignal): Promise<Poll> =>
  getPoll(signal).then((answer) => {
    observePoll(answer);
    return answer;
  });

/** Read `GET /api/update` again. Local files on the server; a failed read keeps what is held. */
export async function loadUpdateStatus(): Promise<void> {
  const read = ++reads;
  loading = true;
  try {
    const status = await getUpdateStatus();
    if (read !== reads) return;
    loadedAt = Date.now();
    noteProgress(status.progress, status.lock?.startedAt);
    publish({ status, ...(view.restart ? {} : { state: status.state }) });
    watchProgress();
  } catch {
    // The poll says when the server is out of reach, and a refused token reaches the shell by itself.
  } finally {
    if (read === reads) loading = false;
  }
}

function noteProgress(progress: UpdateProgress | null, startedAt?: string): void {
  const sameJob = progress !== null && progress.id === view.progress?.id;
  const began = startedAt ? Date.parse(startedAt) : Number.NaN;
  publish({ progress, jobStartedAt: progress === null ? null : sameJob ? view.jobStartedAt : Number.isNaN(began) ? Date.now() : Math.min(began, Date.now()) });
}

/** Read the runner's progress while there is some, and only while somebody is looking. */
function watchProgress(): void {
  clearTimeout(timer);
  timer = undefined;
  const { state } = view;
  if (state === null || (!ACTIVE_STATES.has(state) && state !== "waiting") || listeners.size === 0) return;
  timer = setTimeout(async () => {
    if (typeof document === "undefined" || document.visibilityState !== "hidden") {
      const progress = await getUpdateProgress().catch(() => undefined);
      if (progress !== undefined) noteProgress(progress);
    }
    watchProgress();
  }, state === "waiting" ? WAITING_EVERY_MS : PROGRESS_EVERY_MS);
}

/** The page's update state. The first surface to ask loads it. */
export function useUpdateState(): UpdateView {
  const current = useSyncExternalStore(subscribe, updateView, updateView);
  useEffect(() => {
    if (view.status === null && !loading) void loadUpdateStatus();
    watchProgress();
  }, []);
  return current;
}

const isUpdating = (): boolean => view.restart !== null;

/** Only whether the page is covered: the shell and the rail need not redraw for every percent. */
export function useUpdating(): boolean {
  return useSyncExternalStore(subscribe, isUpdating, isUpdating);
}

/**
 * "Check now": one request to the registry, made by the server. The answer covers every channel, so
 * while one is under way a second would learn nothing more.
 */
export async function checkNow(channel?: UpdateChannel): Promise<void> {
  if (view.checking) return;
  publish({ checking: true, checkProblem: null });
  try {
    const answer = await checkForUpdate(channel);
    if (answer === null) publish({ checkProblem: "Update checks are turned off on this computer by STAPLE_NO_UPDATE_CHECK." });
  } catch (error) {
    publish({ checkProblem: describeRefusal(error).message });
  }
  await loadUpdateStatus();
  publish({ checking: false });
}

/** The answer to "Check for updates?". A yes is also the first day's check. */
export async function answerConsent(check: boolean): Promise<void> {
  await answerUpdateChecks(check);
  if (check) await checkNow();
  else await loadUpdateStatus();
}

/**
 * The channel, as the person just chose it. With daily checks on, choosing one also asks what is newest
 * on it; with them off nothing is asked until "Check now".
 */
export async function switchChannel(channel: UpdateChannel, checks: boolean): Promise<void> {
  await andReload(saveUpdateConfig({ channel }));
  // Not awaited: the choice is saved, and the band says that it is checking.
  if (checks) void checkNow(channel);
}

/** Start what was previewed. The page that starts it is the one that drives its dialog. */
export async function startUpdate(request: UpdateApplyRequest): Promise<void> {
  noteStarted(await applyUpdate(request));
}

export function noteStarted(job: { jobId: string; targetVersion: string }): void {
  publish({
    startedHere: job.jobId,
    jobStartedAt: Date.now(),
    progress: { id: job.jobId, targetVersion: job.targetVersion, phase: "preflight", state: "running" },
    state: "preparing",
  });
  void loadUpdateStatus();
  watchProgress();
}

/** Run a write, then read what it changed. A refusal is the caller's to show. */
export async function andReload<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } finally {
    await loadUpdateStatus();
  }
}
