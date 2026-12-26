/**
 * Every time an issue's identifier changes, the old one is remembered.
 *
 * An identifier is a display allocation, not an identity (`design/sync.md`: *"`issues.id` is
 * the sync identity of an issue … `issues.identifier` is a display allocation"*), and it
 * can change after people have started using it: sync renumbers an issue two devices
 * numbered alike, a joining workspace yields numbers the repository already uses, and a
 * conflict resolution moves an incumbent aside. By then the old identifier is in commit
 * messages, handoffs and hub cross-links, so a change that forgot it would turn every one
 * of those into a reference to nothing — or, worse, to whichever issue holds the number
 * next.
 *
 * So each move is recorded three times, in `meta`, which never synchronizes (every device
 * makes its own record of the moves it applied):
 *
 *   - `identifier_alias:<from>` — the issue the old identifier meant, consulted by lookups
 *     only when no issue holds that identifier any more. An identifier another issue now
 *     holds means that issue; the alias never overrules a live row.
 *   - `identifier_holders:<from>` — every issue that has left it, with when, which the write
 *     guard reads (`formerHolders`).
 *   - `identifier_moves_pending` — the moves not yet carried to this machine's hub, whose
 *     cross-links name issues by identifier (`Hub.followIdentifierMoves`).
 *
 * Neither is a column or a table, on purpose: a workspace migration moves the schema
 * number every operation carries, and receivers refuse operations stamped above their own
 * schema — one bookkeeping table would make every older device refuse everything this
 * build sends.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { DatabaseSync } from "node:sqlite";
import { readLocalLease } from "./cloud/lease-store.js";
import { isIdeaNumber } from "./idea-numbers.js";
import { nowIso } from "./types.js";

export interface IdentifierMove {
  readonly issueId: string;
  readonly from: string;
  readonly to: string;
  readonly at: string;
}

const ALIAS_PREFIX = "identifier_alias:";
const HOLDERS_PREFIX = "identifier_holders:";
const PENDING_KEY = "identifier_moves_pending";

/** One issue that left an identifier here, and when it left it last. */
export interface FormerHolder {
  readonly issueId: string;
  readonly at: string;
  /**
   * Set when it left the number because a restore removed it (`cloud/rewind.ts`): the issue
   * is gone, so what the guard asks of it is kept here — its title, and who had it checked
   * out when it went.
   */
  readonly removed?: { readonly title: string; readonly checkedOutBy: string | null; readonly heldAs?: string };
}

function readHolders(db: DatabaseSync, identifier: string): FormerHolder[] {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(`${HOLDERS_PREFIX}${identifier}`) as
    | { value: string }
    | undefined;
  if (!row) return [];
  try {
    const parsed = JSON.parse(row.value) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is FormerHolder => typeof entry?.issueId === "string" && typeof entry?.at === "string")
      : [];
  } catch {
    return [];
  }
}

/**
 * EVERY issue that has left an identifier on this device, with when it left — not only the
 * last, which is all the alias keeps.
 *
 * A number can be left by this device's issue, then held and left by another, and another:
 * a settlement, a renumber decided elsewhere, a resolution. Whoever learned the number while
 * any of them held it may still be writing through it, so the write guard asks about all of
 * them (`WorkspaceStore.requireTarget`). A move recorded before this list existed is still
 * in the alias, and is read from there.
 */
export function formerHolders(db: DatabaseSync, identifier: string): FormerHolder[] {
  const holders = readHolders(db, identifier);
  const last = db.prepare("SELECT value FROM meta WHERE key = ?").get(`${ALIAS_PREFIX}${identifier}`) as
    | { value: string }
    | undefined;
  if (last) {
    try {
      const parsed = JSON.parse(last.value) as { issueId?: unknown; at?: unknown };
      if (typeof parsed.issueId === "string" && !holders.some((holder) => holder.issueId === parsed.issueId)) {
        holders.push({ issueId: parsed.issueId, at: typeof parsed.at === "string" ? parsed.at : "" });
      }
    } catch {
      /* a record this build cannot read names nobody */
    }
  }
  const exists = db.prepare("SELECT 1 AS hit FROM issues WHERE id = ?");
  // An issue a restore removed is still one a caller may mean (`recordRemovedHolder`).
  return holders.filter((holder) => holder.removed !== undefined || exists.get(holder.issueId) !== undefined);
}

/**
 * Record that a restore removed an issue holding `identifier` (`cloud/rewind.ts`): a former
 * holder like any issue that moved off it, and the one whose row is gone. A number the rewind
 * vacated used to leave no trace, so the next issue to take it received every write meant for
 * the removed one — an agent's `done` included — with no notice.
 */
export function recordRemovedHolder(
  db: DatabaseSync,
  identifier: string,
  removal: { issueId: string; at: string; title: string; checkedOutBy: string | null },
): void {
  const removed = { title: removal.title, checkedOutBy: removal.checkedOutBy, heldAs: identifier };
  const write = (key: string, holders: readonly FormerHolder[]): void => {
    db.prepare(`INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, JSON.stringify(holders));
  };
  // Every number it left here before, too: a caller may have learned any of them.
  const lists = db.prepare("SELECT key FROM meta WHERE key LIKE ? AND instr(value, ?) > 0").all(`${HOLDERS_PREFIX}%`, removal.issueId) as Array<{ key: string }>;
  for (const { key } of lists) {
    const number = key.slice(HOLDERS_PREFIX.length);
    if (number === identifier) continue;
    write(key, readHolders(db, number).map((holder) => (holder.issueId === removal.issueId ? { ...holder, at: removal.at, removed } : holder)));
  }
  const holders = readHolders(db, identifier).filter((holder) => holder.issueId !== removal.issueId);
  holders.push({ issueId: removal.issueId, at: removal.at, removed });
  write(`${HOLDERS_PREFIX}${identifier}`, holders);
}

/**
 * What a restore removed under an issue id here (`recordRemovedHolder`): the number it held
 * when it went, when, its title and who had it checked out. Null for an id no restore removed.
 */
export function removedByRestore(
  db: DatabaseSync,
  issueId: string,
): { identifier: string; at: string; title: string; checkedOutBy: string | null } | null {
  if (db.prepare("SELECT 1 AS hit FROM issues WHERE id = ?").get(issueId)) return null;
  const lists = db.prepare("SELECT key FROM meta WHERE key LIKE ? AND instr(value, ?) > 0").all(`${HOLDERS_PREFIX}%`, issueId) as Array<{ key: string }>;
  for (const { key } of lists) {
    const listed = key.slice(HOLDERS_PREFIX.length);
    const holder = readHolders(db, listed).find((entry) => entry.issueId === issueId && entry.removed !== undefined);
    if (!holder?.removed) continue;
    // Every number it had left carries the removal, and names the one it held when it went.
    return { identifier: holder.removed.heldAs ?? listed, at: holder.at, title: holder.removed.title, checkedOutBy: holder.removed.checkedOutBy };
  }
  return null;
}

/**
 * Give an existing issue a new identifier, and remember the old one.
 *
 * The one writer of `issues.identifier` on an existing row, so that no path can move an
 * issue without leaving the alias and the hub record behind. A no-op when the issue
 * already carries `to`.
 */
export function moveIdentifier(db: DatabaseSync, issueId: string, to: string, at: string = nowIso()): IdentifierMove | null {
  const row = db.prepare("SELECT identifier FROM issues WHERE id = ?").get(issueId) as { identifier: string } | undefined;
  if (!row || row.identifier === to) return null;
  db.prepare("UPDATE issues SET identifier = ? WHERE id = ?").run(to, issueId);
  /**
   * An idea that was an epic once keeps its idea number beside the identifier that is it
   * (`undoScaffold`, `store.ts`): one number, so they move as one. Not onto a stand-in, which
   * whoever settles it replaces.
   */
  if (isIdeaNumber(to) && !to.includes("+") && isIdeaNumber(row.identifier)) db.prepare("UPDATE issues SET plan_idea_number = ? WHERE id = ? AND plan_idea_number IS NOT NULL").run(to, issueId);
  const move = { issueId, from: row.identifier, to, at };
  recordIdentifierMove(db, move);
  return move;
}

/** Record a move that has already been written to `issues`. */
export function recordIdentifierMove(db: DatabaseSync, move: IdentifierMove): void {
  if (move.from === move.to) return;
  db.prepare(
    `INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(`${ALIAS_PREFIX}${move.from}`, JSON.stringify({ issueId: move.issueId, to: move.to, at: move.at }));
  // And beside the last, every issue that has ever left it here (`formerHolders`).
  const holders = readHolders(db, move.from).filter((holder) => holder.issueId !== move.issueId);
  holders.push({ issueId: move.issueId, at: move.at });
  db.prepare(
    `INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(`${HOLDERS_PREFIX}${move.from}`, JSON.stringify(holders));
  const pending = readPending(db);
  pending.push(move);
  db.prepare(
    `INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(PENDING_KEY, JSON.stringify(pending));
}

/**
 * The issue an identifier used to name, when no issue names it now.
 *
 * Follows a chain — `TST-2` moved to `TST-2+1`, which moved to `TST-9` — to the issue at the
 * end of it; the alias records the issue id, so the chain is one read however long it is.
 */
export function aliasedIssueId(db: DatabaseSync, identifier: string): string | null {
  const held = db.prepare("SELECT 1 AS hit FROM issues WHERE identifier = ?").get(identifier);
  if (held) return null;
  return formerHolderOf(db, identifier);
}

/**
 * The issue that moved off this identifier here, whether or not another issue holds it
 * now — what a search for an identifier somebody wrote down should also find.
 */
export function formerHolderOf(db: DatabaseSync, identifier: string): string | null {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(`${ALIAS_PREFIX}${identifier}`) as
    | { value: string }
    | undefined;
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.value) as { issueId?: unknown };
    if (typeof parsed.issueId !== "string") return null;
    const exists = db.prepare("SELECT 1 AS hit FROM issues WHERE id = ?").get(parsed.issueId);
    return exists ? parsed.issueId : null;
  } catch {
    return null;
  }
}

/** Every move not yet carried to the hub, oldest first. */
export function pendingIdentifierMoves(db: DatabaseSync): IdentifierMove[] {
  return readPending(db);
}

/** Forget the first `count` pending moves, once the hub has them. */
export function settleIdentifierMoves(db: DatabaseSync, count: number): void {
  const rest = readPending(db).slice(count);
  if (rest.length === 0) {
    db.prepare("DELETE FROM meta WHERE key = ?").run(PENDING_KEY);
    return;
  }
  db.prepare("UPDATE meta SET value = ? WHERE key = ?").run(JSON.stringify(rest), PENDING_KEY);
}

function readPending(db: DatabaseSync): IdentifierMove[] {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(PENDING_KEY) as { value: string } | undefined;
  if (!row) return [];
  try {
    const parsed = JSON.parse(row.value) as unknown;
    return Array.isArray(parsed) ? (parsed as IdentifierMove[]) : [];
  } catch {
    return [];
  }
}

/**
 * The move off an identifier recorded here — which issue left it, and when — whether or not
 * another issue holds it now.
 */
export function formerMove(db: DatabaseSync, identifier: string): { issueId: string; at: string } | null {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(`${ALIAS_PREFIX}${identifier}`) as
    | { value: string }
    | undefined;
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.value) as { issueId?: unknown; at?: unknown };
    if (typeof parsed.issueId !== "string") return null;
    if (!db.prepare("SELECT 1 AS hit FROM issues WHERE id = ?").get(parsed.issueId)) return null;
    return { issueId: parsed.issueId, at: typeof parsed.at === "string" ? parsed.at : "an earlier sync" };
  } catch {
    return null;
  }
}

/**
 * What a caller is told when an identifier it used was renumbered on this device.
 *
 * Log-order settlement moves an issue off a number another device claimed first
 * (`cloud/claims.ts`), and the number then names that other issue. A process that learned
 * `TRA-2` before the move and uses it after — an agent between `checkout` and `done`, a
 * handoff, a script — would reach a different issue and never know. So every resolution of
 * an identifier with a move off it recorded here leaves a notice, and the surfaces put it in
 * the response the caller reads: the CLI on stdout and in `--json`, MCP in the tool
 * result (`takeRenumberNotices`). A write through such a number, while the issue that moved
 * may be the one meant — checked out, leased here, or moved within the day — is refused
 * instead (`WorkspaceStore.requireTarget`).
 */
export interface RenumberNotice {
  /** The identifier as the caller used it. */
  readonly identifier: string;
  /** When the issue that held it moved off it, here. */
  readonly renumberedAt: string;
  /** That issue, and the identifier it holds now: null when a restore removed it. */
  readonly issueId: string;
  readonly nowIdentifier: string | null;
  /** Set when the issue that held it was removed by a restore (`cloud/rewind.ts`). */
  readonly removedByRestore?: { readonly title: string };
  /** What the identifier names now, when a restore emptied it and another issue took it. */
  readonly nowNames?: { readonly id: string; readonly identifier: string; readonly title: string };
  /** Whether the identifier names another issue now (it resolved to that one). */
  readonly nowNamesAnother: boolean;
  readonly message: string;
}

const pendingNotices: RenumberNotice[] = [];

export function noteRenumber(notice: Omit<RenumberNotice, "message">): void {
  if (pendingNotices.some((held) => held.identifier === notice.identifier && held.issueId === notice.issueId)) return;
  const message = notice.removedByRestore
    ? `${notice.identifier}'s earlier issue "${notice.removedByRestore.title}" (${notice.issueId}) was removed by a restore here at ${notice.renumberedAt}; ` +
      (notice.nowNames
        ? `${notice.identifier} now names "${notice.nowNames.title}" (${notice.nowNames.id}).`
        : `${notice.identifier} names nothing now.`)
    : notice.nowNamesAnother
    ? `${notice.identifier} was renumbered here at ${notice.renumberedAt}; your earlier ${notice.identifier} is now ` +
      `${notice.nowIdentifier}, and ${notice.identifier} now names another issue.`
    : `${notice.identifier} was renumbered here at ${notice.renumberedAt}; it is now ${notice.nowIdentifier}.`;
  pendingNotices.push({ ...notice, message });
}

/** Every notice since the last call, oldest first — and forget them. */
export function takeRenumberNotices(): RenumberNotice[] {
  return pendingNotices.splice(0, pendingNotices.length);
}

/**
 * How long after a renumber a write through the number the issue left is refused: a day.
 *
 * Long enough to cover the work that learned the old number before the move — an agent
 * between `checkout` and `done`, a handoff written this morning, a script's variable — and
 * short enough that, once everybody has moved on, the number is simply the issue that holds
 * it now, with the notice (`WorkspaceStore.requireTarget`, `design/sync.md`).
 */
export const RENUMBER_GUARD_MS = 24 * 60 * 60 * 1000;

type FormerTicket = { id: string; identifier: string; title: string; checkout_agent: string | null };

/** Shared by local writes and read-only foreign lookups. A restore removes both the
 * checkout and the lease, so a removed ticket only guards its number for one day. */
export function guardedFormerHolders(db: DatabaseSync, spellings: string[], currentId: string, device: string | null) {
  const hot: Array<{ issue: FormerTicket; number: string; at: string; reasons: string[]; removed: boolean }> = [];
  for (const number of spellings) {
    for (const holder of formerHolders(db, number)) {
      if (holder.issueId === currentId || hot.some((entry) => entry.issue.id === holder.issueId)) continue;
      const live = db.prepare("SELECT id, identifier, title, checkout_agent FROM issues WHERE id = ?").get(holder.issueId) as FormerTicket | undefined;
      const recent = Date.now() - Date.parse(holder.at) < RENUMBER_GUARD_MS;
      const removed = live ? undefined : holder.removed;
      if (!live && (!removed || !recent)) continue;
      const issue = live ?? { id: holder.issueId, identifier: number, title: removed!.title, checkout_agent: removed!.checkedOutBy };
      const reasons: string[] = [];
      if (removed) reasons.push("the restore removed it");
      if (issue.checkout_agent !== null) reasons.push(removed ? `it was checked out by ${issue.checkout_agent} when it went` : `it is checked out by ${issue.checkout_agent}`);
      const lease = readLocalLease(db, issue.id);
      if (lease !== null && (device === null || lease.deviceId === device)) reasons.push("this device holds its lease");
      if (recent) reasons.push(removed ? "less than a day ago" : "it moved less than a day ago");
      if (reasons.length) hot.push({ issue, number, at: holder.at, reasons, removed: !!removed });
    }
  }
  return hot;
}

/** The whole process acknowledges: a CLI command run with `--ack-renumber`. */
let processAcknowledged = false;
/**
 * One call acknowledges — an MCP write with `acknowledgeRenumber` — for as long as that call
 * runs, awaits included, and for nothing that runs beside it.
 */
const callAcknowledged = new AsyncLocalStorage<boolean>();

/**
 * Run `fn` with a caller's acknowledgement that a number it uses may have moved: its writes
 * go to whichever issue holds the number now, with the notice, instead of being refused.
 * `acknowledgeRenumber` on an MCP write. The acknowledgement follows `fn` across every
 * `await`, and ends with it — another call running meanwhile does not have it.
 */
export function withRenumberAcknowledged<T>(on: boolean, fn: () => T): T {
  return on ? callAcknowledged.run(true, fn) : fn();
}

/** For a process that runs one command: the acknowledgement holds for all of it. */
export function acknowledgeRenumbers(): void {
  processAcknowledged = true;
}

export function renumbersAcknowledged(): boolean {
  return processAcknowledged || callAcknowledged.getStore() === true;
}
