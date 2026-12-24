/**
 * AN ANSWER TO A SOURCE REVISION, IN PLACE (I-STA-9 DESIGN-SPEC §2.6, §4.10, §5.3): Verify at rN
 * with its evidence, or Not affected with its reason. One short form where the question was
 * asked: the Readiness card, the drawer's Behind card, an Inbox sub-row. Nothing reopens a
 * ticket: a done ticket stays done, and the answer is the record.
 *
 * The form sends the revision the person was looking at. A source that moved on while they
 * looked is refused with the store's sentence ("… moved to r3 while you were reviewing. Nothing
 * was recorded."), shown under the form with the fields kept.
 */
import { LoaderCircle } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SEGMENT, SEGMENT_IDLE, SEGMENT_PRESSED, SEGMENT_TRACK } from "@/components/ui/segmented";
import { answerSource } from "@/lib/api";
import { describeRefusal } from "@/lib/refusal";
import { cn } from "@/lib/utils";
import { personActor } from "@/detail/parts/person";

export type AnswerKind = "verify" | "not_affected";

export const EVIDENCE_MODES = ["CI run", "Ticket", "Note"] as const;
export type EvidenceMode = (typeof EVIDENCE_MODES)[number];

/** Field text is 16px below md so focusing never zooms a phone. */
const FIELD = "h-8 min-h-0 text-base md:text-body";

/**
 * What one piece of evidence is sent as: a CI link as it is, a run number as `CI run #4611`, a
 * ticket by its reference, a note as its words.
 */
export function evidenceOf(mode: EvidenceMode, raw: string): string {
  const value = raw.trim();
  if (mode === "Ticket") return value.toUpperCase();
  if (mode === "CI run") return /^https?:\/\//i.test(value) ? value : `CI run ${value}`;
  return value;
}

/** Whether the evidence field holds enough to send. */
export function evidenceReady(mode: EvidenceMode, raw: string): boolean {
  const value = raw.trim();
  if (!value) return false;
  return mode === "Ticket" ? /^[a-z][a-z0-9]*-\d+$/i.test(value) : true;
}

/** `workspace:REF` when the workspace is known: a source or ticket from anywhere. */
export const portableRef = (ref: string, workspace: string | null | undefined) => (workspace ? `${workspace}:${ref}` : ref);

export interface AnswerTarget {
  /** The workspace the write goes through (one this page serves). */
  ws: string;
  source: { ref: string; workspace: string | null; name: string };
  /** The revision under review: `r2`, `v1.21`. */
  revision: string | null;
  consumer: { ref: string; workspace: string | null; isDone?: boolean };
}

export function SourceAnswerForm({
  target,
  kind,
  onDone,
  onCancel,
  className,
}: {
  target: AnswerTarget;
  kind: AnswerKind;
  /** The sentence the place shows after saving, in place of a toast. */
  onDone: (saved: string) => void;
  onCancel: () => void;
  className?: string;
}) {
  const id = useId();
  const [mode, setMode] = useState<EvidenceMode>("CI run");
  const [value, setValue] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const verify = kind === "verify";
  const ready = verify ? evidenceReady(mode, value) : note.trim().length > 0;
  const revision = target.revision ?? "the new revision";

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || !ready) return;
    setSaving(true);
    setError("");
    try {
      const actor = personActor();
      await answerSource({
        ws: target.ws,
        source: portableRef(target.source.ref, target.source.workspace),
        ...(target.revision ? { expected: target.revision } : {}),
        consumer: target.consumer.ref,
        ...(target.consumer.workspace ? { workspace: target.consumer.workspace } : {}),
        kind,
        ...(verify
          ? { evidence: [evidenceOf(mode, value)], ...(mode !== "Note" && note.trim() ? { note: note.trim() } : {}) }
          : { reason: note.trim() }),
        ...(actor ? { actor } : {}),
      });
      const stays = target.consumer.isDone ? ` ${target.consumer.ref} stays done. It is not reopened.` : "";
      onDone(verify ? `Verified at ${revision}.${stays}` : `Not affected by ${revision}.${stays}`);
    } catch (failure) {
      setError(describeRefusal(failure).message);
      setSaving(false);
    }
  }

  const missing = verify ? "Add evidence to verify it" : "Say why it is not affected";
  return (
    <form
      className={cn("flex min-w-0 flex-col gap-2 text-label", className)}
      onSubmit={save}
      onKeyDown={(event) => {
        // Escape closes the form first, then whatever holds it.
        if (event.key === "Escape") {
          event.stopPropagation();
          onCancel();
        }
      }}
      onClick={(event) => event.stopPropagation()}
      data-answer-form={kind}
      aria-label={verify ? `Verify ${target.consumer.ref} at ${revision}` : `${target.consumer.ref} is not affected`}
    >
      {verify ? (
        <>
          <div role="group" aria-label="Evidence" className={cn(SEGMENT_TRACK, "flex w-full max-w-80")}>
            {EVIDENCE_MODES.map((each) => (
              <button
                key={each}
                type="button"
                aria-pressed={mode === each}
                className={cn(SEGMENT, mode === each ? SEGMENT_PRESSED : SEGMENT_IDLE, "flex-1")}
                onClick={() => {
                  if (each !== mode) {
                    setMode(each);
                    setValue("");
                    setError("");
                  }
                }}
              >
                {each}
              </button>
            ))}
          </div>
          <Input
            autoFocus
            aria-label={mode === "Ticket" ? "Ticket" : mode === "CI run" ? "CI run" : "Note"}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder={mode === "Ticket" ? "A ticket, such as EXE-533" : mode === "CI run" ? "Run link or number" : "What was checked"}
            className={FIELD}
          />
          {mode !== "Note" ? (
            <Input aria-label="Optional note" value={note} onChange={(event) => setNote(event.target.value)} placeholder="Optional note" className={FIELD} />
          ) : null}
        </>
      ) : (
        <Input
          autoFocus
          aria-label="Reason"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder="Why the change does not touch what it uses"
          className={FIELD}
        />
      )}
      {error ? (
        <p role="alert" className="m-0 text-caption text-destructive" data-answer-refused="">
          {error}
        </p>
      ) : null}
      <div className="flex items-center gap-1.5">
        <Button type="submit" size="sm" className="h-7 min-h-0" disabled={!ready || saving} aria-describedby={ready ? undefined : `${id}-missing`}>
          {saving ? <LoaderCircle aria-hidden className="size-3.5 animate-spin" /> : null}
          {verify ? "Record verification" : "Record"}
        </Button>
        <Button type="button" variant="ghost" size="sm" className="h-7 min-h-0" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <span id={`${id}-missing`} className="sr-only">
          {missing}
        </span>
      </div>
    </form>
  );
}

/**
 * The two answers as buttons, and the one form they open, in place. Used wherever a ticket is
 * behind its source: the Readiness card, the Contracts table, the drawer card, an Inbox sub-row.
 */
export function AnswerButtons({
  target,
  onSaved,
  size = "sm",
  className,
  formClassName,
  tabIndex,
}: {
  target: AnswerTarget;
  onSaved: (saved: string) => void;
  size?: "sm" | "xs";
  className?: string;
  formClassName?: string;
  tabIndex?: number;
}) {
  const [open, setOpen] = useState<AnswerKind | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const button = size === "xs" ? "h-6 min-h-0 px-1.5 text-label" : "h-7 min-h-0 px-2 text-label";
  if (saved) {
    return (
      <p role="status" className="m-0 text-caption text-text-secondary" data-answer-saved="">
        {saved}
      </p>
    );
  }
  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      <div className="flex flex-wrap items-center gap-1.5">
        {(["verify", "not_affected"] as const).map((kind) => (
          <Button
            key={kind}
            type="button"
            variant={size === "xs" ? "ghost" : "outline"}
            size="sm"
            tabIndex={tabIndex}
            aria-pressed={open === kind}
            className={button}
            data-answer={kind}
            onClick={(event) => {
              event.stopPropagation();
              setOpen(open === kind ? null : kind);
            }}
          >
            {kind === "verify" ? `Verify at ${target.revision ?? "the new revision"}` : "Not affected"}
          </Button>
        ))}
      </div>
      {open ? (
        <SourceAnswerForm
          key={open}
          target={target}
          kind={open}
          className={formClassName}
          onCancel={() => setOpen(null)}
          onDone={(message) => {
            setOpen(null);
            setSaved(message);
            onSaved(message);
          }}
        />
      ) : null}
    </div>
  );
}
