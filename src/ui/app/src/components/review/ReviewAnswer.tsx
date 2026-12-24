/**
 * THE REVIEW'S FOOT AND ITS ANSWERS (DESIGN-SPEC §4.10 foot, §4.14 phone, C10). On a desk the foot
 * holds the chosen ticket and one sentence on the left, and the three answers on the right as
 * outline buttons. A click opens that answer's form above the foot. On a phone the answers are a
 * bottom bar, and a form is a bottom sheet over the review with the filled button at full width.
 *
 *   Verify at r2     evidence (CI run | Ticket | Note), a field and a note   Record verification
 *   File follow-up   a preview of each ticket it creates                     Create follow-up
 *   Not affected     a reason, required                                      Record
 *
 * Several tickets chosen at once answer together: one write, each ticket's outcome reported. A
 * follow-up refused in one workspace never undoes the others, and Try again never makes a second.
 * The write names the revision reviewed: a source that moved meanwhile is refused, and the form
 * offers the newer revision. Someone else's answer to the same revision takes the form's place.
 */
import { CheckCircle2, Info, LoaderCircle, TriangleAlert, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { evidenceOf, evidenceReady, EVIDENCE_MODES, type EvidenceMode } from "@/components/coordination/SourceAnswerForm";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SEGMENT, SEGMENT_IDLE, SEGMENT_PRESSED, SEGMENT_TRACK } from "@/components/ui/segmented";
import { personActor } from "@/detail/parts/person";
import { ApiError, answerSource } from "@/lib/api";
import { describeRefusal } from "@/lib/refusal";
import type { BulkSourceAnswerResult, SourceAnswerRow, SourceChange } from "@/lib/types";
import { cn } from "@/lib/utils";
import {
  andList,
  answeredWords,
  asksForAnswer,
  consumerKey,
  followUpTitle,
  footSentence,
  movedTo,
  nextReleaseOf,
  nothingInScope,
  type Consumer,
} from "./review-model";

export type AnswerKind = "verify" | "follow_up" | "not_affected";

/** What a ticket's answer holds while it is being typed. Kept per ticket while the selection changes (§6). */
export interface AnswerDraft {
  open: AnswerKind | null;
  mode: EvidenceMode;
  value: string;
  note: string;
  reason: string | null;
  titles: Record<string, string>;
}
export const emptyDraft = (): AnswerDraft => ({ open: null, mode: "CI run", value: "", note: "", reason: null, titles: {} });

/** Field text is 16px below md so focusing never zooms a phone. */
const FIELD = "h-8 min-h-0 text-base md:text-body";

export type Outcome =
  | { kind: "done"; lines: string[] }
  | { kind: "partial"; created: string[]; refused: Array<{ key: string; identifier: string; message: string }> }
  | { kind: "answered"; words: string }
  | { kind: "moved"; to: string; message: string };

const LABEL: Record<AnswerKind, (to: string) => string> = {
  verify: (to) => `Verify at ${to}`,
  follow_up: () => "File follow-up",
  not_affected: () => "Not affected",
};

export function ReviewAnswer({
  change,
  chosen,
  ws,
  draft,
  setDraft,
  desk,
  onAnswered,
  onMoved,
  close,
}: {
  change: SourceChange;
  chosen: Consumer[];
  ws: string | undefined;
  draft: AnswerDraft;
  setDraft: (next: AnswerDraft) => void;
  desk: boolean;
  onAnswered: () => void;
  onMoved: (to: string) => void;
  close: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const to = change.toLabel ?? "the new revision";
  const asking = chosen.filter(asksForAnswer);
  const nothing = nothingInScope(change, chosen);
  const next = change.draft ? nextReleaseOf(change) : null;
  const kinds: AnswerKind[] = change.draft ? ["follow_up"] : nothing ? ["not_affected", "verify", "follow_up"] : ["verify", "follow_up", "not_affected"];
  const refs = asking.map((consumer) => consumer.identifier);
  const allDecided = change.consumers.length > 0 && !change.consumers.some(asksForAnswer);

  const open = (kind: AnswerKind | null) => {
    setError("");
    setOutcome(null);
    setDraft({ ...draft, open: kind, reason: kind === "not_affected" && draft.reason === null && nothing ? nothing : draft.reason });
  };

  async function send(rows: SourceAnswerRow[]) {
    setSaving(true);
    setError("");
    try {
      const actor = personActor();
      const result = await answerSource({
        ...(ws ? { ws } : {}),
        source: change.source.workspace ? `${change.source.workspace}:${change.source.identifier}` : change.source.identifier,
        // A draft has no release to name; a release names the revision reviewed and the base it was measured from.
        ...(change.draft ? {} : { expected: change.toLabel ?? undefined, ...(change.fromCommit ? { expectedFrom: change.fromCommit } : {}) }),
        answers: rows,
        ...(actor ? { actor } : {}),
      });
      report(result, rows);
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === "revision_conflict") {
        const moved = movedTo(failure);
        setOutcome({ kind: "moved", to: moved ?? "a newer revision", message: failure.message });
      } else {
        setError(describeRefusal(failure).message);
      }
    } finally {
      setSaving(false);
    }
  }

  function report(result: BulkSourceAnswerResult, rows: SourceAnswerRow[]) {
    const byKey = new Map(asking.map((consumer) => [consumerKey(consumer), consumer]));
    const created: string[] = [];
    const refused: Array<{ key: string; identifier: string; message: string }> = [];
    let answeredFirst: string | null = null;
    result.results.forEach((row, index) => {
      const key = rows[index]?.workspace ? `${rows[index]!.workspace}:${rows[index]!.consumer}` : rows[index]?.consumer ?? row.consumer;
      const identifier = byKey.get(key)?.identifier ?? row.consumer;
      if (row.status === "refused") refused.push({ key, identifier, message: row.error?.message ?? "refused" });
      else if (row.status === "already_decided" && row.existing) answeredFirst = answeredWords(row.existing, to);
      else if (row.issue) created.push(`${row.issue.identifier} created · found in ${identifier}`);
    });
    if (refused.length) {
      setOutcome({ kind: "partial", created, refused });
      if (created.length) onAnswered();
      return;
    }
    if (answeredFirst && result.results.length === 1) {
      setOutcome({ kind: "answered", words: answeredFirst });
      onAnswered();
      return;
    }
    const stays = asking.filter((consumer) => consumer.category === "done").map((consumer) => consumer.identifier);
    const kind = draft.open;
    const lines = kind === "follow_up"
      ? created.length ? created : [`Follow-up filed for ${andList(refs)}`]
      : [kind === "verify" ? `Verified at ${to}` : `Not affected by ${to}`];
    if (stays.length) lines.push(`${andList(stays)} ${stays.length === 1 ? "stays done. It is" : "stay done. They are"} not reopened.`);
    setOutcome({ kind: "done", lines });
    setDraft(emptyDraft());
    onAnswered();
  }

  function rowsFor(kind: AnswerKind, only?: ReadonlySet<string>): SourceAnswerRow[] {
    return asking
      .filter((consumer) => !only || only.has(consumerKey(consumer)))
      .map((consumer) => {
        const base = { consumer: consumer.identifier, ...(consumer.workspace ? { workspace: consumer.workspace } : {}) };
        if (kind === "verify") {
          return { ...base, kind, evidence: [evidenceOf(draft.mode, draft.value)], ...(draft.mode !== "Note" && draft.note.trim() ? { note: draft.note.trim() } : {}) };
        }
        if (kind === "not_affected") return { ...base, kind, reason: (draft.reason ?? "").trim() };
        const title = (draft.titles[consumerKey(consumer)] ?? followUpTitle(consumer, change.source.name, to)).trim();
        return { ...base, kind, title };
      });
  }

  const ready = draft.open === "verify"
    ? evidenceReady(draft.mode, draft.value)
    : draft.open === "not_affected"
      ? !!draft.reason?.trim()
      : draft.open === "follow_up"
        ? asking.every((consumer) => (draft.titles[consumerKey(consumer)] ?? followUpTitle(consumer, change.source.name, to)).trim())
        : false;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!draft.open || !ready || saving) return;
    void send(rowsFor(draft.open));
  };

  const formBody = outcome && outcome.kind !== "done" ? (
    <OutcomePanel
      outcome={outcome}
      change={change}
      saving={saving}
      cancel={() => setOutcome(null)}
      retry={(keys) => void send(rowsFor(draft.open ?? "follow_up", new Set(keys)))}
      review={(rev) => onMoved(rev)}
    />
  ) : draft.open ? (
    <AnswerForm
      kind={draft.open}
      change={change}
      asking={asking}
      draft={draft}
      setDraft={setDraft}
      ready={ready}
      saving={saving}
      error={error}
      submit={submit}
      cancel={() => open(null)}
      desk={desk}
    />
  ) : null;

  const left = asking.length > 1
    ? <span className="text-label font-medium" data-review-selected-count="">{asking.length} tickets selected</span>
    : chosen[0] ? (
      <span className="flex min-w-0 items-center gap-2 text-label">
        <span className="shrink-0 rounded-full border px-2 py-0.5 font-mono text-caption">{chosen[0].identifier}</span>
        <span className="min-w-0 truncate text-text-secondary" data-review-foot-sentence="">{footSentence(chosen[0])}</span>
      </span>
    ) : null;

  const decided = allDecided ? (
    <span className="flex items-center gap-2 text-label text-text-secondary" data-review-all-decided="">
      <CheckCircle2 aria-hidden className="size-4 text-[var(--status-task-done)]" />
      {change.consumers.length === 1
        ? `${change.consumers[0]!.identifier} is decided for ${to}`
        : change.consumers.length === 2 ? `Both tickets are decided for ${to}` : `All tickets are decided for ${to}`}
    </span>
  ) : null;

  const buttons = asking.length ? (
    <div className={cn("flex items-center gap-1.5", !desk && "w-full")}>
      {kinds.map((kind) => (
        <Button
          key={kind}
          type="button"
          variant="outline"
          size="sm"
          className={cn("sr-answer h-8 min-h-0 px-2.5 text-label", !desk && "flex-1 px-1")}
          aria-pressed={draft.open === kind}
          onClick={() => open(draft.open === kind ? null : kind)}
          data-review-answer={kind}
        >
          {LABEL[kind](to)}
        </Button>
      ))}
    </div>
  ) : null;

  if (!desk) {
    return (
      <>
        <div className="shrink-0 border-t bg-surface-overlay px-3 py-2" data-review-bottom-bar="">
          {outcome?.kind === "done" ? <SavedLines lines={outcome.lines} /> : null}
          {buttons ?? decided ?? <span className="text-label text-text-secondary">{chosen[0] ? footSentence(chosen[0]) : null}</span>}
          {change.draft && asking.length ? <p className="m-0 pt-1 text-caption text-text-tertiary">Verify and Not affected open when {next} is tagged</p> : null}
        </div>
        {formBody ? (
          <div className="absolute inset-0 z-20 flex flex-col justify-end" data-review-sheet="">
            <button type="button" aria-label="Close the answer" className="absolute inset-0 bg-scrim" onClick={() => open(null)} />
            <div role="dialog" aria-label={draft.open ? LABEL[draft.open](to) : "Answer"} className="relative max-h-[85%] overflow-y-auto rounded-t-xl border-t bg-surface-overlay px-4 pt-2 pb-4">
              <span aria-hidden className="mx-auto mb-2 block h-1 w-9 rounded-full bg-border" />
              {formBody}
            </div>
          </div>
        ) : null}
      </>
    );
  }

  return (
    <div className="shrink-0 border-t" data-review-foot="">
      {formBody ? <div className="max-h-[min(42dvh,340px)] overflow-y-auto border-b px-4 py-3">{formBody}</div> : null}
      <div className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          {outcome?.kind === "done" ? <SavedLines lines={outcome.lines} /> : null}
          {decided ?? (outcome?.kind === "done" ? null : left)}
        </div>
        {change.draft && asking.length ? <span className="text-caption text-text-tertiary" data-review-draft-foot="">Verify and Not affected open when {next} is tagged</span> : null}
        {buttons}
        {allDecided ? <Button size="sm" variant="outline" className="h-8 min-h-0" onClick={close}>Done</Button> : null}
      </div>
    </div>
  );
}

function SavedLines({ lines }: { lines: string[] }) {
  return (
    <p role="status" className="m-0 text-label text-text-secondary" data-review-saved="">
      {lines.join(". ").replace(/\.\./g, ".")}
    </p>
  );
}

function AnswerForm({
  kind,
  change,
  asking,
  draft,
  setDraft,
  ready,
  saving,
  error,
  submit,
  cancel,
  desk,
}: {
  kind: AnswerKind;
  change: SourceChange;
  asking: Consumer[];
  draft: AnswerDraft;
  setDraft: (next: AnswerDraft) => void;
  ready: boolean;
  saving: boolean;
  error: string;
  submit: (event: FormEvent) => void;
  cancel: () => void;
  desk: boolean;
}) {
  const to = change.toLabel ?? "the new revision";
  const refs = asking.map((consumer) => consumer.identifier);
  const appliesTo = asking.length > 1 ? `Applies to ${andList(refs)}` : null;
  const filled = kind === "verify" ? "Record verification" : kind === "not_affected" ? "Record" : asking.length > 1 ? `Create ${asking.length} follow-ups` : "Create follow-up";
  const done = asking.filter((consumer) => consumer.category === "done").map((consumer) => consumer.identifier);
  return (
    <form className="flex min-w-0 flex-col gap-2.5 text-label" onSubmit={submit} data-review-form={kind} aria-label={LABEL[kind](to)}>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h3 className="m-0 text-label font-semibold">{LABEL[kind](to)}</h3>
        <span className="text-caption text-text-tertiary" data-review-applies="">
          {appliesTo ?? (kind === "verify" ? `Records that ${refs[0]} holds at ${to}.` : kind === "not_affected" ? `Records that ${to} does not touch what ${refs[0]} uses.` : `A new ticket in ${asking[0]?.workspace ?? "its workspace"}, found in ${refs[0]}.`)}
        </span>
      </div>
      {kind === "verify" ? (
        <div className={cn("grid gap-2", desk && "grid-cols-[auto_minmax(0,1fr)] items-center")}>
          <span className="text-caption text-text-secondary">Evidence</span>
          <div className={cn("flex min-w-0 gap-2", !desk && "flex-col")}>
            <div role="group" aria-label="Evidence" className={cn(SEGMENT_TRACK, "flex", !desk && "w-full")}>
              {EVIDENCE_MODES.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={draft.mode === mode}
                  className={cn(SEGMENT, draft.mode === mode ? SEGMENT_PRESSED : SEGMENT_IDLE, "flex-1")}
                  onClick={() => { if (mode !== draft.mode) setDraft({ ...draft, mode, value: "" }); }}
                >
                  {mode}
                </button>
              ))}
            </div>
            <Input
              autoFocus
              aria-label={draft.mode}
              value={draft.value}
              onChange={(event) => setDraft({ ...draft, value: event.target.value })}
              placeholder={draft.mode === "Ticket" ? "A ticket in any workspace, such as exe:EXE-533" : draft.mode === "CI run" ? "Run link or number" : "What was checked"}
              className={cn(FIELD, "min-w-0 flex-1")}
            />
          </div>
          {draft.mode !== "Note" ? (
            <>
              <span className="text-caption text-text-secondary">Note</span>
              <Input aria-label="Optional note" value={draft.note} onChange={(event) => setDraft({ ...draft, note: event.target.value })} placeholder="Optional note" className={FIELD} />
            </>
          ) : null}
        </div>
      ) : kind === "not_affected" ? (
        <Input
          autoFocus
          aria-label="Reason"
          value={draft.reason ?? ""}
          onChange={(event) => setDraft({ ...draft, reason: event.target.value })}
          placeholder="Why the change does not touch what it uses"
          className={FIELD}
        />
      ) : (
        <div className={cn("grid gap-2", desk && asking.length > 1 && "grid-cols-2")}>
          {asking.map((consumer) => {
            const key = consumerKey(consumer);
            return (
              <div key={key} className="flex min-w-0 flex-col gap-1.5 rounded-lg border p-2.5" data-review-follow-up={consumer.identifier}>
                <span className="text-caption text-text-secondary">Task in {consumer.workspace ?? "its workspace"}</span>
                <Input
                  aria-label={`Title of the follow-up for ${consumer.identifier}`}
                  value={draft.titles[key] ?? followUpTitle(consumer, change.source.name, to)}
                  onChange={(event) => setDraft({ ...draft, titles: { ...draft.titles, [key]: event.target.value } })}
                  className={FIELD}
                />
                <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-caption">
                  <dt className="text-text-tertiary">Found in</dt>
                  <dd className="m-0 font-mono">{consumer.identifier}</dd>
                  <dt className="text-text-tertiary">Contract with</dt>
                  <dd className="m-0 truncate">{change.source.name} at {to}</dd>
                  {consumer.watches.length ? (
                    <>
                      <dt className="text-text-tertiary">Watches</dt>
                      <dd className="m-0 truncate font-mono">{consumer.watches.join(", ")}</dd>
                    </>
                  ) : null}
                </dl>
              </div>
            );
          })}
          <p className="m-0 flex items-center gap-1.5 text-caption text-text-secondary" data-review-stays-done="">
            <Info aria-hidden className="size-3.5 shrink-0" />
            {done.length
              ? `${andList(done)} ${done.length === 1 ? "stays done. It is" : "stay done. They are"} not reopened.`
              : `${andList(refs)} ${refs.length === 1 ? "keeps its status" : "keep their status"}. Nothing is reopened.`}
          </p>
        </div>
      )}
      {error ? <p role="alert" className="m-0 text-caption text-destructive" data-review-refused="">{error}</p> : null}
      <div className={cn("flex items-center justify-end gap-1.5", !desk && "flex-col-reverse items-stretch")}>
        <Button type="button" variant="ghost" size="sm" className="h-8 min-h-0" onClick={cancel} disabled={saving}>Cancel</Button>
        <Button type="submit" size="sm" className={cn("h-8 min-h-0", !desk && "w-full")} disabled={!ready || saving} data-review-submit={kind}>
          {saving ? <LoaderCircle aria-hidden className="size-3.5 animate-spin" /> : null}
          {filled}
        </Button>
      </div>
    </form>
  );
}

/** The states that take the form's place: some follow-ups failed, someone answered first, the source moved. */
export function OutcomePanel({
  outcome,
  change,
  saving,
  cancel,
  retry,
  review,
}: {
  outcome: Exclude<Outcome, { kind: "done" }>;
  change: SourceChange;
  saving: boolean;
  cancel: () => void;
  retry: (keys: string[]) => void;
  review: (to: string) => void;
}) {
  if (outcome.kind === "answered") {
    return (
      <p role="status" className="m-0 flex items-center gap-2 rounded-lg border px-3 py-2 text-label" data-review-answered-first="">
        <CheckCircle2 aria-hidden className="size-4 text-[var(--status-task-done)]" />
        {outcome.words}
      </p>
    );
  }
  if (outcome.kind === "moved") {
    return (
      <div role="alert" className="flex flex-col gap-2 rounded-lg border border-[var(--warn-ground-border)] bg-[var(--warn-ground)] px-3 py-2.5 text-label" data-review-moved={outcome.to}>
        <p className="m-0 flex items-center gap-2 font-semibold">
          <TriangleAlert aria-hidden className="size-4 text-[var(--plain-tight-fg)]" />
          {change.source.name} moved to {outcome.to} while you were reviewing
        </p>
        <p className="m-0 text-text-secondary">
          Nothing was recorded. The change shown is from {change.fromLabel ?? "the earlier revision"} to {change.toLabel ?? "the revision reviewed"}.
        </p>
        <Button variant="outline" size="sm" className="h-7 min-h-0 w-fit" onClick={() => review(outcome.to)} data-review-again={outcome.to}>
          Review {outcome.to}
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2 text-label" data-review-partial="">
      <p className="m-0 text-caption text-text-tertiary">Some follow-ups could not be created</p>
      <ul className="m-0 flex list-none flex-col divide-y rounded-lg border p-0">
        {outcome.created.map((line) => (
          <li key={line} className="flex items-center gap-2 px-3 py-1.5" data-review-created="">
            <CheckCircle2 aria-hidden className="size-4 shrink-0 text-[var(--status-task-done)]" />
            {line}
          </li>
        ))}
        {outcome.refused.map((row) => (
          <li key={row.key} className="flex items-center gap-2 px-3 py-1.5" data-review-refused-row={row.identifier}>
            <TriangleAlert aria-hidden className="size-4 shrink-0 text-[var(--plain-tight-fg)]" />
            <span className="min-w-0">{row.identifier}: refused. {row.message}</span>
          </li>
        ))}
      </ul>
      <div className="flex items-center gap-2">
        <span className="flex-1 text-caption text-text-tertiary">Trying again never makes a second follow-up.</span>
        <Button type="button" variant="ghost" size="sm" className="h-7 min-h-0" onClick={cancel} disabled={saving}><X aria-hidden />Cancel</Button>
        <Button type="button" size="sm" className="h-7 min-h-0" disabled={saving} onClick={() => retry(outcome.refused.map((row) => row.key))} data-review-try-again="">
          {saving ? <LoaderCircle aria-hidden className="size-3.5 animate-spin" /> : null}
          Try again
        </Button>
      </div>
    </div>
  );
}
