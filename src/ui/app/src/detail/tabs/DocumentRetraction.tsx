/**
 * Taking a document back, from the Documents tab: Revert and Retract on a document, and the
 * retracted ones with who, when and why, each with Restore. Reverting and retracting need a
 * reason, because it is what the history says; restoring may give one.
 *
 * Every write carries the revision this page believed current, so somebody else's newer one is
 * a refusal the dialog shows, never overwritten. The buttons are drawn only while the
 * `retraction` experiment is on; what is retracted stays listed whether it is on or off.
 */
import { FileX2 } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { action, ApiError, REVISION_CONFLICT_CODE } from "@/lib/api";
import { labEnabled } from "@/lib/labs";
import { useOptionalSession } from "@/lib/session";
import type { RetractedDocument } from "@/lib/types";
import { PersonChip, RelativeTime, SectionHeading } from "../parts";
import { personActor } from "../parts/person";
import { Dot } from "./Dot";
import { documentName, personKind } from "./document-names";
import { retractWrite, revertWrite, unretractWrite, type TabWrite } from "./writes";

/** Whether this workspace's documents can be reverted, retracted and restored from the page. */
export function useCanTakeBack(workspace: string): boolean {
  return labEnabled(useOptionalSession()?.labs, "retraction", workspace);
}

/** What the open dialog is about: one document, and the revision the page read. */
export type TakeBack = { key: string; name: string; base: number } & (
  | { verb: "revert"; revision: number }
  | { verb: "retract"; instructions: boolean }
  | { verb: "restore"; restores: number | null }
);

function words(take: TakeBack): { title: string; says: string; button: string; placeholder: string } {
  if (take.verb === "revert") {
    return {
      title: `Go back to revision ${take.revision}?`,
      says: `Its text becomes a new revision of ${take.name}. The revisions since then stay in the history.`,
      button: "Revert",
      placeholder: "What is wrong with the current text",
    };
  }
  if (take.verb === "retract") {
    return {
      title: `Retract ${take.name}?`,
      says: `Agents, search and the plan stop reading it${take.instructions ? ", and it stops instructing the tickets beneath this one" : ""}. The history keeps it, and a person can restore it if it still fits this record.`,
      button: "Retract",
      placeholder: "Why it is wrong",
    };
  }
  return {
    title: `Restore ${take.name}?`,
    says: `${take.restores === null ? "Its last text" : `Revision ${take.restores}`} comes back as a new revision, and everything that reads documents reads it again.`,
    button: "Restore",
    placeholder: "Why it was right after all",
  };
}

function writeOf(take: TakeBack, workspace: string, issueId: string, reason: string): TabWrite {
  if (take.verb === "revert") return revertWrite(workspace, issueId, take.key, take.revision, take.base, reason, personActor());
  if (take.verb === "retract") return retractWrite(workspace, issueId, take.key, take.base, reason, personActor());
  return unretractWrite(workspace, issueId, take.key, take.base, reason, personActor());
}

/** The question, its reason, and the refusal in place when the write is refused. */
export function TakeBackDialog({
  take,
  workspace,
  issueId,
  onClose,
  onDone,
}: {
  take: TakeBack;
  workspace: string;
  issueId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const id = useId();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { title, says, button, placeholder } = words(take);
  const required = take.verb !== "restore";

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || (required && !reason.trim())) return;
    setBusy(true);
    setError("");
    try {
      const write = writeOf(take, workspace, issueId, reason.trim());
      await action(write.target, write.payload);
      onDone();
    } catch (caught) {
      // AuthError never lands here: the api client hands those to the shell.
      setError(
        !(caught instanceof ApiError)
          ? String(caught)
          : caught.code === REVISION_CONFLICT_CODE
            ? "Somebody wrote a newer revision while this was open. Nothing was changed: close this, read it, then decide."
            : caught.message,
      );
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="sm:max-w-[440px]" data-take-back={take.verb}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{says}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-3" onSubmit={(event) => void save(event)}>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-reason`}>{required ? "Reason" : "Reason (optional)"}</Label>
            <Textarea
              id={`${id}-reason`}
              autoFocus
              required={required}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              className="text-base md:text-body"
              placeholder={placeholder}
            />
          </div>
          {error ? <p role="alert" className="m-0 text-label text-destructive" data-take-back-error="">{error}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button type="submit" variant={take.verb === "retract" ? "destructive" : "default"} disabled={busy || (required && !reason.trim())} data-take-back-confirm="">
              {button}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The retracted documents of a ticket: what each was called, who retracted it, when and why. */
export function RetractedDocuments({
  documents,
  canRestore,
  onRestore,
}: {
  documents: readonly RetractedDocument[];
  canRestore: boolean;
  onRestore: (take: TakeBack) => void;
}) {
  if (documents.length === 0) return null;
  return (
    <section aria-label="Retracted documents" className="mt-8 min-w-0" data-retracted-documents="">
      <SectionHeading action={<span className="text-text-tertiary tabular-nums">{documents.length}</span>}>Retracted</SectionHeading>
      <ul className="m-0 list-none overflow-hidden rounded-[10px] border border-border p-0">
        {documents.map((doc) => {
          const name = documentName(doc.key, doc.title);
          return (
            <li key={doc.key} className="border-t border-border px-3 py-2 first:border-t-0" data-retracted-document={doc.key}>
              <div className="flex min-h-7 min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
                <FileX2 aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />
                <span className="min-w-0 truncate text-body text-text-secondary line-through">{name}</span>
                <span className="flex min-w-0 items-center gap-x-1.5 text-label text-text-secondary">
                  {doc.by ? <PersonChip name={doc.by} kind={personKind(doc.by)} /> : <span>Unknown author</span>}
                  <Dot />
                  <span className="whitespace-nowrap text-text-tertiary">
                    <RelativeTime iso={doc.at} inSentence />
                  </span>
                </span>
                {canRestore ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="ml-auto h-7 px-2 text-label"
                    aria-label={`Restore ${name}`}
                    onClick={() => onRestore({ verb: "restore", key: doc.key, name, base: doc.revision, restores: doc.restores })}
                  >
                    Restore
                  </Button>
                ) : null}
              </div>
              {doc.reason ? <p className="m-0 mt-0.5 pl-6 text-label text-pretty text-text-secondary">{doc.reason}</p> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
