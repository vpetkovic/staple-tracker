import { setMaxListeners } from "node:events";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { dataVersion } from "../db.js";
import { acquireFileLock } from "../file-lock.js";
import { resolveDeviceId } from "../journal.js";
import { readWithRetry, tolerateLock } from "../poll.js";
import { databaseFile } from "../run-attachment.js";
import type { WorkspaceStore } from "../store.js";
import { StapleError } from "../types.js";
import { activationStatus, subscriptionApproved } from "./activation.js";
import { cursorAt, cursorFile, mismatch, nextDelivery, ready, withApprovals, type Cursor } from "./cursor.js";
import type { PublicEvent } from "./events.js";
import { listPlugins, pluginDirectory } from "./inventory.js";
import { PLUGIN_LIMITS } from "./limits.js";
import { pluginPaths } from "./paths.js";
import { PluginPool } from "./pool.js";
import { workspaceSession } from "./session.js";
import { databaseKeyHash, workspaceKey } from "./workspace-key.js";

function subscriptions(store: WorkspaceStore, key: string) {
  return listPlugins().flatMap(plugin => {
    if ("problem" in plugin || !plugin.manifest.contributes.events) return [];
    const { id } = plugin;
    const { activation, state } = activationStatus(id, store);
    return plugin.manifest.contributes.events.map(({ name, events }) => {
      const approved = events.filter(event => subscriptionApproved(activation, name, event));
      const unapproved = events.filter(event => !approved.includes(event));
      const command = unapproved.length ? "staple plugins enable " + id + " --ws " + store.slug : undefined;
      return { id, name, events: approved, unapproved, command, subscription: id + "/" + name,
        consent: activation?.consent, state, file: cursorFile(key, id, name) };
    });
  });
}
type Subscription = ReturnType<typeof subscriptions>[number];

function validate(store: WorkspaceStore, sub: Subscription, cursor: Cursor) {
  const reason = mismatch(store, cursor);
  if (reason) throw new StapleError("conflict", reason + " Check the workspace before running staple plugins subscriptions reset " +
    sub.subscription + " --ws " + store.slug + ".");
}

// Lock files can outlive their writers. Never print a path or a control
// sequence from one in place of a hostname.
function hostName(host: string) {
  return /^[\p{L}\p{N}_.-]{1,255}$/u.test(host) ? host : "unknown";
}

export function subscriptionStatus(store: WorkspaceStore) {
  const head = cursorAt(store);
  return subscriptions(store, workspaceKey(store)).map(sub => {
    const saved = sub.file.read();
    const cursor = saved ?? head;
    const reason = mismatch(store, cursor);
    const lock = sub.file.inspectLock();
    const state = reason ? "mismatch" : !sub.consent ? sub.state : !sub.events.length ? "not approved" : !saved ? "new" :
      cursor.paused ? "paused" : cursor.nextAttempt > Date.now() ? "waiting" : "ready";
    return { subscription: sub.subscription, position: cursor.seq, after: cursor.after, state, reason,
      unapproved: sub.unapproved, command: sub.command, lock: lock && { ...lock, host: hostName(lock.host) },
      lag: Math.max(0, head.seq - cursor.seq) + (cursor.after ? 1 : 0), failures: cursor.failures, nextAttempt: cursor.nextAttempt || null };
  });
}

export function changeSubscription(store: WorkspaceStore, subscription: string, action: "retry" | "skip" | "reset" | "replay", from?: number) {
  const sub = subscriptions(store, workspaceKey(store)).find(s => s.subscription === subscription);
  if (!sub) throw new StapleError("validation", "Choose a subscription from staple plugins subscriptions --ws " + store.slug + ".");
  const lock = sub.file.lock();
  if ("heldBy" in lock) throw new StapleError("conflict", "This subscription is busy. Retry after the delivery finishes.");
  try {
    let cursor;
    if (action === "reset") cursor = cursorAt(store);
    else if (action === "replay") {
      if (!sub.events.length) throw new StapleError("forbidden", "Approve the subscription first. Run " + sub.command + ".");
      cursor = cursorAt(store, Math.max(0, from! - 1));
    } else {
      cursor = sub.file.read();
      if (!cursor) throw new StapleError("validation", "Start staple plugins watch --ws " + store.slug + " first.");
      validate(store, sub, cursor);
      cursor = withApprovals(store, cursor, sub.events);
      if (action === "skip") {
        const through = cursorAt(store).seq;
        for (;;) {
          const page = nextDelivery(store, cursor, sub.events, through);
          cursor = page.next;
          if (page.event) break;
          if (!page.more) throw new StapleError("validation", "There is no pending event to skip.");
        }
      }
    }
    if (action === "reset" || action === "replay") cursor = withApprovals(store, cursor, sub.events, action === "replay");
    sub.file.save({ ...cursor, ...ready });
    return cursor.seq;
  } finally { lock.release(); }
}

export interface WatchNotice {
  type: "held" | "unapproved" | "started" | "stopped" | "active" | "inactive" | "replay" | "delivered" | "failed" | "paused";
  subscription?: string;
  seq?: number;
  event?: string;
  unapproved?: string[];
  command?: string;
  pid?: number;
  host?: string;
  identifier?: string;
  failures?: number;
  nextAttempt?: number;
}
interface WatchOptions {
  signal: AbortSignal;
  report(notice: WatchNotice): void;
  outputBlocked?(): boolean;
  plugin?: string;
  subscription?: string;
  replayFrom?: number;
  pollIntervalMs?: number;
  refreshIntervalMs?: number;
}

const DEFAULT_POLL_INTERVAL_MS = 500;
const DEFAULT_REFRESH_INTERVAL_MS = 1000;
type Holder = { pid: number; host: string };
type Active = Subscription & { version?: number; saved?: Cursor; holder?: Holder };

/** No iterator or transaction lives across a plugin call. Each subscription
 * drains independently, retaining just one invocation until its reply. */
export async function watchPlugins(store: WorkspaceStore, options: WatchOptions) {
  const interval = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const refreshInterval = options.refreshIntervalMs ?? DEFAULT_REFRESH_INTERVAL_MS;
  const key = readWithRetry(() => workspaceKey(store), interval);
  const path = databaseFile(store.db);
  const changed = () => new StapleError("conflict", "The workspace or device changed. Check staple plugins subscriptions --ws " + store.slug + ".");
  // SQLite keeps the old file open after a rename. Its data_version can
  // stay unchanged forever, so check the file part of the key independently.
  function checkWorkspace(fileOnly = false) {
    try {
      if (fileOnly ? path === null || key.endsWith("-" + databaseKeyHash(path)) : workspaceKey(store) === key) return;
    } catch (error) {
      if (!["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
    throw changed();
  }
  const paths = pluginPaths();
  pluginDirectory(paths, paths.locks, true);
  const lock = acquireFileLock(join(paths.locks, "watch-" + key + ".lock"));
  if ("heldBy" in lock) throw new StapleError("conflict", "A watcher already owns " + store.slug + " (PID " + lock.heldBy.pid +
    " on " + hostName(lock.heldBy.host) + "). Stop it before starting another.");
  const pool = new PluginPool();
  const active = new Map<string, Active>();
  const pending = new Map<string, Promise<void>>();
  const controller = new AbortController();
  const { signal } = controller;
  setMaxListeners(0, signal);
  const { report } = options;
  let failure: unknown;
  let wake: (() => void) | undefined;
  const stop = () => { controller.abort(); wake?.(); };
  options.signal.addEventListener("abort", stop, { once: true });

  // Installation and consent records are atomically replaced. Check their
  // directories so an idle tick needs only the data_version SQLite probe.
  const revision = (dir: string) => {
    if (!pluginDirectory(paths, dir)) return "";
    const stat = lstatSync(dir, { bigint: true, throwIfNoEntry: false });
    return stat ? stat.ino + "/" + stat.ctimeNs : "";
  };
  let inventory: string | undefined;
  let warned = new Map<string, string>();
  function held(sub: Active, owner: Holder) {
    if (sub.holder?.pid === owner.pid && sub.holder.host === owner.host) return;
    sub.holder = owner;
    report({ type: "held", subscription: sub.subscription, pid: owner.pid, host: hostName(owner.host) });
  }

  function refresh() {
    for (const sub of active.values()) {
      // A separate CLI can retry, skip or reset while this watcher is idle.
      if (pending.has(sub.subscription)) continue;
      const owner = sub.file.inspectLock();
      if (owner && !owner.stale) held(sub, owner);
      else if (sub.holder || owner?.stale) {
        sub.holder = undefined;
        sub.version = undefined;
      }
      const saved = sub.file.read();
      if (JSON.stringify(sub.saved) !== JSON.stringify(saved)) sub.version = undefined;
      sub.saved = saved;
    }
    const stamp = revision(paths.installed) + ":" + revision(join(paths.workspaces, key));
    if (stamp === inventory) return;
    const selected = subscriptions(store, key).filter(s => (!options.plugin || options.plugin === s.id) &&
      (!options.subscription || options.subscription === s.subscription));
    const current = new Map(selected.filter(s => s.consent).map(s => [s.subscription, s]));
    for (const [name, sub] of active) {
      if (current.get(name)?.consent === sub.consent) continue;
      pool.revoke(sub.id, key);
      active.delete(name);
      report({ type: "inactive", subscription: name });
    }
    const missing = new Map<string, string>();
    for (const sub of selected) {
      if (sub.consent && !active.has(sub.subscription)) active.set(sub.subscription, sub);
      if (!sub.command) continue;
      const names = sub.unapproved.join(",");
      missing.set(sub.subscription, names);
      if (warned.get(sub.subscription) !== names)
        report({ type: "unapproved", subscription: sub.subscription, unapproved: sub.unapproved, command: sub.command });
    }
    warned = missing;
    inventory = stamp;
  }

  async function deliver(sub: Active, cursor: Cursor, event: PublicEvent, next: Cursor) {
    const details = { subscription: sub.subscription, seq: next.seq, event: event.name, identifier: event.identifier };
    let failed = false;
    try {
      const session = workspaceSession(sub.id, store);
      if (session.consent !== sub.consent) { inventory = undefined; return; }
      await session.deliverEvent(pool, sub.name, event, signal);
    } catch { failed = true; }
    if (signal.aborted) return;
    const activeConsent = readWithRetry(() => {
      checkWorkspace();
      return activationStatus(sub.id, store).activation?.consent;
    }, interval);
    if (activeConsent !== sub.consent) { inventory = undefined; return; }
    readWithRetry(() => validate(store, sub, failed ? cursor : next), interval);
    if (failed) {
      const failures = cursor.failures + 1;
      const paused = failures >= PLUGIN_LIMITS.eventFailures;
      const nextAttempt = paused ? 0 : Math.max(Date.now() + 1000 * 2 ** (failures - 1), pool.retryAt(sub.id, key));
      sub.saved = { ...cursor, failures, paused, nextAttempt };
      sub.file.save(sub.saved);
      report({ ...details, type: paused ? "paused" : "failed", failures, nextAttempt });
    } else {
      sub.file.save(next);
      sub.saved = next;
      report({ ...details, type: "delivered" });
    }
  }

  function tick(sub: Active, version: number) {
    if (options.outputBlocked?.() || pending.has(sub.subscription) || sub.version === version) return;
    if (sub.saved && (sub.saved.paused || sub.saved.nextAttempt > Date.now())) return;
    if (pool.retryAt(sub.id, key) > Date.now()) return;
    const guard = sub.file.lock();
    if ("heldBy" in guard) return held(sub, guard.heldBy);
    sub.holder = undefined;
    let handedOff = false;
    try {
      const saved = sub.file.read();
      const cursor = withApprovals(store, saved ?? cursorAt(store), sub.events);
      validate(store, sub, cursor);
      if (cursor !== saved) sub.file.save(cursor);
      if (!sub.events.length) {
        sub.saved = cursor;
        sub.version = version;
        return;
      }
      if (!sub.saved) report({ type: cursor.paused ? "paused" : "active", subscription: sub.subscription,
        seq: cursor.seq, failures: cursor.failures });
      sub.saved = cursor;
      if (cursor.paused || cursor.nextAttempt > Date.now()) return;
      const page = nextDelivery(store, cursor, sub.events);
      if (!page.event) {
        if (page.next !== cursor) sub.file.save(page.next);
        sub.saved = page.next;
        if (!page.more) sub.version = version;
        return page.more;
      }
      handedOff = true;
      pending.set(sub.subscription, deliver(sub, cursor, page.event, page.next).finally(() => {
        pending.delete(sub.subscription);
        guard.release();
        wake?.();
      }).catch(error => {
        failure = error;
        stop();
      }));
    } finally { if (!handedOff) guard.release(); }
  }

  try {
    if (options.replayFrom !== undefined) {
      changeSubscription(store, options.subscription!, "replay", options.replayFrom);
      report({ type: "replay", subscription: options.subscription, seq: options.replayFrom });
    }
    let refreshAt = 0;
    let checkedVersion = -1;
    let checkAt = performance.now() + 1000;
    let started = false;
    const initialDevice = resolveDeviceId();
    while (!signal.aborted && !options.signal.aborted) {
      if (performance.now() >= checkAt) {
        checkWorkspace(true);
        checkAt = performance.now() + 1000;
      }
      const more = tolerateLock(() => {
        const version = dataVersion(store.db);
        if (version !== checkedVersion) checkWorkspace();
        if (initialDevice !== resolveDeviceId()) throw changed();
        checkedVersion = version;
        if (inventory === undefined || Date.now() >= refreshAt) {
          refresh();
          if (!started && options.subscription && !active.has(options.subscription) && !warned.has(options.subscription))
            throw new StapleError("validation", "Choose an enabled subscription from staple plugins subscriptions --ws " + store.slug + ".");
          refreshAt = Date.now() + refreshInterval;
        }
        let drain = false;
        for (const sub of active.values()) if (tick(sub, version)) drain = true;
        if (!started) report({ type: "started" });
        started = true;
        return drain;
      });
      if (signal.aborted) break;
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, more ? 0 : Math.min(interval, Math.ceil(checkAt - performance.now())));
        wake = () => { clearTimeout(timer); resolve(); };
      });
      wake = undefined;
    }
    if (failure) throw failure;
  } finally {
    options.signal.removeEventListener("abort", stop);
    controller.abort();
    try {
      await Promise.allSettled(pending.values());
      await pool.dispose();
    } finally { lock.release(); }
  }
  report({ type: "stopped" });
}
