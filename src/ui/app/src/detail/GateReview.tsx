/**
 * THE REVIEW GATE BLOCK — Q4 (STA-147), rebuilt from Q2's first cut (STA-144).
 *
 * ══ WHY IT IS ITS OWN FILE NOW ═══════════════════════════════════════════════════════
 *
 * Q2 grew this inside `IssueActions.tsx`, next to the claim row, and that was right while
 * it was six lines. It is not six lines: it is a header, a grouped checklist, three verbs
 * and a disclosure, and it is the one block in the detail panel with a LAYOUT CONTRACT
 * (below) that a reviewer has to be able to read without scrolling past the takeover
 * buttons to find it. `IssueActions` keeps the verbs an agent performs on its own work;
 * this file is the verbs a named human performs on somebody else's.
 *
 * ══ THE LAYOUT CONTRACT — VP's review of Q2, 2026-09-02 ══════════════════════════════
 *
 * What VP saw: "the first one is a checkbox, then the task number split across two rows,
 * followed by the task title. The title overflows, requiring a horizontal scroll."
 *
 * Both halves had a specific cause, and both are now structurally impossible rather than
 * merely fixed:
 *
 *   THE IDENTIFIER WRAPPED because Q2's row was a `flex` whose identifier `<span>` had
 *   neither `flex-shrink: 0` nor `white-space: nowrap`. Flexbox shrinks an item to its
 *   min-content before it touches its siblings, and the min-content of `STA-147` is the
 *   width of `STA-` — so under any pressure at all the number went to line two and the
 *   row grew to twice the height of its neighbours. That is the "overlap".
 *
 *   THE DRAWER SCROLLED because the checklist was a bare `<fieldset>`. A fieldset carries
 *   a UA `min-inline-size: min-content` that no amount of `min-width: 0` on its
 *   DESCENDANTS can reach past, so it refused to shrink and pushed the whole action strip
 *   wider than the drawer that contains it.
 *
 * The row is now a GRID, not a flex, with four tracks that cannot renegotiate. Since STA-810
 * the reference sits at the end, as on every other row in the detail:
 *
 *     [check 16px] [status 16px] [title minmax(0, 1fr)] [identifier max-content]
 *
 * `minmax(0, 1fr)` on the title is the load-bearing half — a bare `1fr` keeps an auto
 * min-content floor and the title silently refuses to ellipsize. It is the same clause,
 * for the same reason, that `.staple-row` states in task-list.css, and it is the single
 * most common way a row like this gets built wrong.
 *
 * ── HOW THE FOUR COLUMNS ALIGN DOWN THE LIST WITHOUT `subgrid` ──────────────────────
 *
 * Each row is its own grid, so a `max-content` identifier track fed by the text alone
 * would be measured per row and `STA-9` would start its title several pixels left of
 * `STA-147`'s. The fix is one number measured once: `gateIdWidth()` returns the longest
 * identifier's length, the list sets it as `--gate-id-w: {n}ch`, and every identifier
 * takes that as an explicit width — so the `max-content` track, which takes an item's
 * specified width as its contribution, comes out identical on every row.
 *
 * The `ch` MUST land on the identifier and not on the row. An unregistered custom property
 * substitutes textually and `ch` means "the advance of a 0 in THIS element's font", so the
 * same `6ch` is 39.6px on the mono identifier and 63.6px on the sans row. detail.css has
 * the measured numbers; the first cut of this ticket put it on the row and spent 24px of
 * the title's track on nothing.
 *
 * Subgrid would also work and is one line shorter. It is not used because it puts the
 * alignment in a place no test can assert: `gateIdWidth` is a pure function with a unit
 * test, and a subgrid track is a fact only a browser knows.
 *
 * ══ WHY NOT `TaskRowLine` IN ITS `panel` PRESET ══════════════════════════════════════
 *
 * It was the first thing tried, and it CANNOT meet this ticket's first acceptance
 * criterion. `task-list.css` §14 contains
 *
 *     @media (max-width: 719px) { .staple-row { height: 56px; grid-template-rows: 28px 28px } }
 *
 * — a VIEWPORT query, not a container query. The drawer is `min(46rem, 94vw)`, so a
 * 420px-wide drawer only exists inside a ~447px viewport and a 560px drawer inside a
 * ~596px one. Both are below that breakpoint, so the shared row would deliberately
 * render as TWO LINES at exactly the two widths this ticket requires one. That is not a
 * bug in §14 — a tree row at 447px genuinely has more to say than one line holds — it is
 * a container whose rule does not fit this content.
 *
 * Three smaller reasons point the same way. The preset's select column is
 * `.staple-row-check`, which is `opacity: 0` until its row is hovered and `display: none`
 * below 719px — Q2 already wrote down why that is wrong for a checklist, where the boxes
 * ARE the content. The row is a click target carrying `role="row"` / `role="option"`, and
 * a checkbox label nested inside a selectable option is two controls fighting over one
 * click. And the preset renders priority, labels, the claim pill, the assignee avatar and
 * the dependency badges, which is a great deal of furniture for a four-item decision.
 *
 * So: a purpose-built list, on the SAME tokens, at the SAME 28px compact row height, with
 * the SAME `StatusIcon` component and the same title/`title=` bargain. What is shared is
 * shared; what differs, differs on purpose.
 */
import { ShieldCheck } from "lucide-react";
import { useId, useState } from "react";
import { StatusIcon } from "@/components/task-list/StatusIcon";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { formatAgo } from "@/lib/claim";
import { impliedSelection, selectionRoots, subtreeOf } from "@/lib/derived-queued";
import type { GateQueueEntry, GateRelease, IssueGate } from "@/lib/types";

/**
 * ══ WHAT "SEND BACK" DOES, IN ONE SENTENCE ═══════════════════════════════════════════
 *
 * VP's review of Q4: "I do not know whether typing changes gets processed or is just a
 * comment." That is a fair reading of a button labelled "Request changes" above a box
 * labelled "What has to change?" — nothing on the screen said the note is stored, that
 * the parent moves, or what happens to the queue, and all three are consequences a
 * reviewer is entitled to know BEFORE they type.
 *
 * So the action is named for what it does to the ticket — it sends it back — and the
 * three consequences are printed above the box rather than discovered afterwards. The
 * SAME sentence is the CLI's `request-changes --help`, the MCP `request_changes`
 * description and the paragraph in design/semantics.md. One wording, four surfaces: if the
 * behaviour ever changes, the grep that finds one finds them all.
 *
 * The COMMAND is still `request-changes` / `request_changes`. Renaming a shipped verb to
 * improve a button's label would break every script and agent that calls it, and the
 * label is the thing that was wrong.
 */
export function sendBackContract(identifier: string): string {
  return `Posts your note as a comment on ${identifier}, returns it to todo for the next agent, and keeps the queued children parked until you approve.`;
}

/**
 * The widest identifier in the list, in characters — the one number the four columns
 * align on. Never below `MIN_ID_CH`, so a workspace whose identifiers are all `WOR-1`
 * still gets a checkbox that is not jammed against a status icon; never above
 * `MAX_ID_CH`, because an identifier is not the content and a pathological prefix must
 * not be allowed to eat the title's track.
 *
 * Pure, and exported, because this IS the alignment: a test can assert it, whereas a
 * `subgrid` track is a fact only a browser knows.
 */
export const MIN_ID_CH = 6;
export const MAX_ID_CH = 12;

export function gateIdWidth(children: readonly { identifier: string }[]): number {
  let widest = MIN_ID_CH;
  for (const child of children) widest = Math.max(widest, child.identifier.length);
  return Math.min(widest, MAX_ID_CH);
}

/**
 * HOW FAR TO INDENT A ROW AT `depth` — Q5 (STA-154).
 *
 * The store's `depth` starts at 1 for a direct child of the gate holder, so the first
 * level is flush and each level below it steps in once.
 *
 * CLAMPED at `MAX_INDENT_STEPS`, and the clamp is not decoration. `depth` is bounded
 * only by the tree-depth cap, and the drawer is 420px wide at its narrowest; an
 * unclamped indent would spend the whole title track on whitespace long before it hit
 * that cap, leaving a column of ellipses that says nothing. Past four steps the reader
 * has the shape from the rows above anyway — the indent's job is to show WHICH SUBTREE a
 * row is in, and after four levels the identifier prefix and the run of rows do that
 * better than another 14px.
 *
 * Pure and exported for the same reason `gateIdWidth` is: a padding computed in a
 * template literal is a fact only a browser knows, and this one has an edge case.
 */
export const MAX_INDENT_STEPS = 4;

export function indentSteps(depth: number): number {
  if (!Number.isFinite(depth)) return 0;
  return Math.min(Math.max(Math.trunc(depth) - 1, 0), MAX_INDENT_STEPS);
}

/**
 * The quiet inline beside the eyebrow: who has to act, and how long they have had it.
 *
 * `changes_requested` is the interesting case and it must NOT read like a closed gate.
 * The children are still queued behind it — `ACTIVE_GATE_STATES` in derived-queued.ts
 * says so and the store agrees — so the sentence carries the objection AND the fact that
 * the queue is still standing. When the person who objected is the gate's owner (the
 * overwhelmingly common case) naming them twice is noise, so it says "still queued"
 * instead; when a second reviewer objected, the owner is named, because then it is a fact
 * the reader does not already have.
 *
 * The age is OMITTED rather than guessed when the stamp does not parse. `formatAgo` would
 * happily render "0s" from a `NaN`, and a gate that claims to have been opened this
 * second is worse than a gate that does not say.
 */
export function gateStateSummary(gate: IssueGate, now: Date): string {
  const age = (iso: string | null): string => {
    if (!iso) return "";
    const at = Date.parse(iso);
    if (!Number.isFinite(at)) return "";
    return ` · ${formatAgo((now.getTime() - at) / 1000)}`;
  };

  if (gate.state === "changes_requested") {
    const by = gate.resolvedBy ?? gate.owner;
    const since = age(gate.resolvedAt ?? gate.requestedAt);
    return by === gate.owner
      ? `changes requested by ${by}${since} — still queued`
      : `changes requested by ${by}${since} — still awaiting ${gate.owner}`;
  }
  return `awaiting ${gate.owner}${age(gate.requestedAt)}`;
}

/**
 * ── WHY "APPROVE SELECTED" IS A CHECKLIST AND NOT A SECOND BUTTON PER CHILD ──────────
 *
 * VP's decision is that approval is granular: release some children, keep the gate. The
 * natural-looking design is a "release" button on each child row, and it is wrong for
 * this task — a reviewer reading an epic decides about the SET, and per-row buttons make
 * that N separate writes, each of which the other agents see land separately. One
 * checklist and one write is both fewer round trips and a truer record of one decision.
 *
 * ── EVERY CONTROL IS A REAL CONTROL ──────────────────────────────────────────────────
 *
 * Real `<input type="checkbox">` inside a real `<label>`, so the whole 28px row is a
 * click target and the tab order is checkbox → checkbox → … → buttons with no roving
 * tabindex to get wrong. The group is a `<fieldset>` with a `<legend>`, which is what
 * makes "5 queued children" announceable rather than five unrelated boxes. No
 * `div role="checkbox"` anywhere: the native control already has the keyboard behaviour,
 * and the focus ring in detail.css is an ENHANCEMENT of the UA's, not a replacement.
 *
 * ── THE COMMENT BOX IS INLINE, CONDITIONAL, AND BELOW THE BUTTONS ────────────────────
 *
 * "Request changes" reveals a textarea and only then submits, rather than opening a
 * dialog or a `window.prompt`. The store REQUIRES a comment and refuses without one, so a
 * bare button would be a button that always fails on the first click. Revealing the box
 * IS the first click, and the submit is disabled until there is something in it — which
 * means the store's refusal is unreachable from this surface rather than merely unlikely.
 *
 * It is rendered AFTER the actions row in the DOM, which is the whole reason the list
 * does not move when it opens. A disclosure that pushes the thing you were just reading
 * off the screen is a disclosure people learn not to press.
 */
/**
 * WHAT APPROVING WILL DO when nothing is queued behind the gate — said by its outcome, because
 * the store's approval re-derives the parent (`approveGate`): it closes only when everything
 * under it has landed, and otherwise follows its work. `open` is the work still open under the
 * parent, `noun` what it is counted in, `kind` what the parent is ("milestone", "epic").
 */
export interface GateOutcome {
  open: number;
  noun: "task" | "item";
  kind: string;
}

/** The sentence and the button for an empty queue, by outcome. */
export function gateOutcomeWords(outcome: GateOutcome): { sentence: string; button: string } {
  if (outcome.open === 0) return { sentence: "All work here is finished.", button: `Approve and close ${outcome.kind}` };
  const one = outcome.open === 1;
  return {
    sentence: `${outcome.open} ${outcome.noun}${one ? " is" : "s are"} still open. Approving lifts the hold; the ${outcome.kind} closes on its own when ${one ? "it is" : "they are"} done.`,
    button: "Approve and continue",
  };
}

export function GateReview({
  identifier,
  gate,
  queue,
  releases = [],
  onRecall,
  outcome = { open: 0, noun: "task", kind: "task" },
  busy,
  now = new Date(),
  showState = true,
  onApproveAll,
  onApproveSelected,
  onRequestChanges,
}: {
  /** The gated issue itself — the "STA-N" in the Send back contract sentence. */
  identifier: string;
  gate: IssueGate;
  /**
   * `/api/issue`'s `childrenQueued`: the OPEN descendants this gate still holds, flat
   * and pre-ordered, with the depth to indent by. Already filtered by the store — see
   * `lib/derived-queued.ts` on why the browser does not re-derive eligibility.
   */
  queue: readonly GateQueueEntry[];
  releases?: readonly GateRelease[];
  onRecall?: (id: string) => void;
  /** What approving does when the queue is empty (`GateOutcome`). */
  outcome?: GateOutcome;
  busy: boolean;
  /** Injected so the header's age is a pure function of props in tests. */
  now?: Date;
  /**
   * The "awaiting VP · 2h" line. Off where the surrounding page already says who the gate
   * waits for (the detail's status line), so it is said once.
   */
  showState?: boolean;
  onApproveAll: (comment?: string) => void;
  onApproveSelected: (children: string[]) => void;
  /** May resolve to whether it went through; on success the note box clears and closes. */
  onRequestChanges: (comment: string) => void | Promise<boolean>;
}) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [objection, setObjection] = useState<string | null>(null);
  const listId = useId();
  const objectionId = useId();

  const toggle = (id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  /**
   * THE SELECTION, NARROWED TO WHAT IS STILL THERE.
   *
   * `selected` is a set of identifiers and `queue` shrinks underneath it — after a
   * successful "Approve selected", after another agent approves the same child, or on any
   * 1.5s poll that lands between the two. Reading the raw set would leave the button
   * saying "Approve selected (1)" with nothing ticked on screen, and clicking it would
   * send a child the gate has already released.
   *
   * Forget approvals that left the queue. A recalled ticket can reappear in
   * this very panel and must require an explicit new selection.
   */
  const ticked = new Set(queue.filter((row) => selected.has(row.identifier)).map((r) => r.identifier));
  if (ticked.size !== selected.size) setSelected(ticked);
  /** Ticked plus everything underneath: what the click actually releases. */
  const releasing = impliedSelection(queue, ticked);
  /** What goes on the wire — the store propagates a release down a subtree by itself. */
  const roots = selectionRoots(queue, ticked);
  const count = queue.length;

  // The head says what the decision is; the status line above already says who it waits for.
  const asked = gate.requestedBy && gate.requestedBy !== gate.owner ? `${gate.requestedBy.replace(/^goal-run:/, "")} asked ${gate.owner} for a check.` : null;
  const consequence = count > 0
    ? `Approving releases the ${count} ${count === 1 ? "item" : "items"} queued behind it. Tick some to release only those.`
    : null;

  return (
    <section aria-label="Review gate" className="staple-gate" data-gate-state={gate.state}>
      <div className="staple-gate-head">
        <ShieldCheck aria-hidden className="staple-gate-icon" />
        <div className="min-w-0 flex-1">
          <h3 className="staple-gate-eyebrow m-0">Review gate</h3>
          {showState ? <p className="staple-gate-state m-0">{gateStateSummary(gate, now)}</p> : null}
          {asked || consequence ? (
            <p className="staple-gate-state m-0">
              {[asked, consequence].filter(Boolean).join(" ")}
            </p>
          ) : null}
        </div>
      </div>

      {releases.length > 0 ? (
        <div className="staple-gate-body staple-gate-releases">
          {(["unstarted", "claimed", "started", "completed"] as const).map(state => {
            const rows = releases.filter(row => row.state === state);
            if (!rows.length) return null;
            const heading = { unstarted: "Approved here · unstarted", claimed: "Active claims", started: "Previously started", completed: "Finished" }[state];
            return (
              <section key={state} aria-label={heading}>
                <h4 className="staple-gate-legend">{heading} ({rows.length})</h4>
                <ul className="m-0 list-none p-0">
                  {rows.map(row => (
                    <li key={row.id} className="flex min-h-8 items-center justify-between gap-2 text-body">
                      <span className="min-w-0 wrap-anywhere">
                        <span className="text-label text-text-tertiary tabular-nums">{row.identifier}</span> {row.title}
                        {row.inherited ? " · inherited" : null}
                        {row.claimedBy ? ` · ${row.claimedBy}` : null}
                      </span>
                      {state === "unstarted" && onRecall ? (
                        <Button size="xs" variant="ghost" disabled={busy} aria-label={`Recall approval for ${row.identifier}`}
                          onClick={() => onRecall(row.id)}>Recall</Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      ) : null}

      {count > 0 ? (
        <fieldset className="staple-gate-fieldset staple-gate-body">
          <legend id={listId} className="staple-gate-legend">
            {count} queued {count === 1 ? "item" : "items"} — tick the ones to release
          </legend>
          {/*
            The width the four columns align on, set ONCE on the list rather than per row.
            See `gateIdWidth` above for why this is a `ch` on an element whose font is not
            the one it will be measured in.
          */}
          <div
            className="staple-gate-rows"
            style={{ ["--gate-id-w" as string]: `${gateIdWidth(queue)}ch` }}
          >
            {queue.map((row, index) => {
              const implied = !ticked.has(row.identifier) && releasing.has(row.identifier);
              const under = ticked.has(row.identifier) ? subtreeOf(queue, index).length : 0;
              return (
                <label
                  key={row.id}
                  className={implied ? "staple-gate-row staple-gate-row-implied" : "staple-gate-row"}
                  // The indent: padding, so the title's `minmax(0, 1fr)` still absorbs what is left.
                  style={{ ["--gate-depth" as string]: String(indentSteps(row.depth)) }}
                >
                  <input
                    type="checkbox"
                    data-slot="checkbox"
                    // NOT `.staple-row-check` — that one hides until its row is hovered and
                    // vanishes below 719px. See the note on this class in detail.css.
                    className="staple-gate-check"
                    // The name a screen reader reads, apart from the StatusIcon's own name.
                    aria-label={
                      implied
                        ? `${row.identifier}: ${row.title} — released with its parent`
                        : `Release ${row.identifier}: ${row.title}`
                    }
                    // Implied rows are checked AND disabled: the parent's tick releases them anyway.
                    checked={implied || ticked.has(row.identifier)}
                    disabled={busy || implied}
                    onChange={() => toggle(row.identifier)}
                  />
                  <StatusIcon status={row.status} className="staple-gate-row-status" />
                  <span className="staple-gate-row-main">
                    {/* Truncated with the full text in `title`, the shared task row's bargain. */}
                    <span className="staple-gate-row-title" title={row.title}>
                      {row.title}
                    </span>
                    {under > 0 ? (
                      <span
                        className="staple-gate-row-implies"
                        title={`Releases ${under} more underneath ${row.identifier}`}
                      >
                        +{under}
                      </span>
                    ) : null}
                  </span>
                  <span className="staple-gate-row-id">{row.identifier}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
      ) : (
        /*
          THE EMPTY STATE — rule (d) of VP's review. Nothing is queued, so approving lifts the
          hold and the store re-derives the parent: the sentence and the button say the outcome
          (`gateOutcomeWords`), never "close" while work under it is still open.
        */
        <p className="staple-gate-empty staple-gate-body" data-gate-outcome={outcome.open === 0 ? "closes" : "continues"}>
          {gateOutcomeWords(outcome).sentence}
        </p>
      )}

      <div className="staple-gate-actions staple-gate-foot">
        {/*
          Approve selected leads while something is ticked; Approve all leads otherwise. Only
          drawn with something to select, and disabled at zero ticked: an empty list would mean
          "approve the whole gate" to the store. The count is `releasing.size`, the blast radius
          of the click, not the number of boxes clicked.
        */}
        {count > 0 ? (
          <Button
            size="sm"
            variant={roots.length > 0 ? "default" : "outline"}
            disabled={busy || roots.length === 0}
            title={roots.length === 0 ? "Tick at least one queued item" : undefined}
            onClick={() => onApproveSelected(roots)}
          >
            Approve selected ({releasing.size})
          </Button>
        ) : null}
        {/* "Approve all" only while the list is non-empty; empty, it says what it will do. */}
        <Button size="sm" variant={count > 0 && roots.length > 0 ? "outline" : "default"} disabled={busy} onClick={() => onApproveAll()}>
          {count > 0 ? "Approve all" : gateOutcomeWords(outcome).button}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          className="staple-gate-send-back"
          // `aria-expanded` because this button controls the disclosure below it.
          aria-expanded={objection !== null}
          aria-controls={objectionId}
          // The contract rides on the button too, so its consequences are readable before pressing.
          title={sendBackContract(identifier)}
          aria-description={sendBackContract(identifier)}
          onClick={() => setObjection((current) => (current === null ? "" : null))}
        >
          Send back…
        </Button>
      </div>

      {objection !== null ? (
        <div id={objectionId} className="staple-gate-objection staple-gate-foot">
          {/* ABOVE the field, before a character is typed: what the note does is known first. */}
          <p id={`${objectionId}-help`} className="staple-gate-objection-help">
            {sendBackContract(identifier)}
          </p>
          <label htmlFor={`${objectionId}-input`} className="staple-gate-objection-label">
            Note to the agent
          </label>
          <Textarea
            id={`${objectionId}-input`}
            aria-describedby={`${objectionId}-help`}
            autoFocus
            rows={3}
            className="text-base md:text-body"
            value={objection}
            onChange={(event) => setObjection(event.target.value)}
          />
          <div className="staple-gate-actions">
            <Button
              size="sm"
              disabled={busy || objection.trim().length === 0}
              onClick={() => {
                // Cleared and closed once it went through, so a second tap cannot resend it.
                void Promise.resolve(onRequestChanges(objection.trim())).then((ok) => {
                  if (ok !== false) setObjection(null);
                });
              }}
            >
              Send back with note
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setObjection(null)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
