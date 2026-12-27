/** What the editor asks before something is lost: leaving, discarding, and a draft another device has saved. */
import { useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useBackToClose } from "@/lib/back-to-close";
import { changesWords as changes, editedName, type FlowEditor } from "./use-flow-editor";

/** A choice between more than two ways on. The safe one has the focus; Escape and Back are it. */
export function Choice({ title, children, safe, others, onSafe, name }: { title: string; children: ReactNode; safe: string; others: ReactNode; onSafe: () => void; name: string }) {
  const first = useRef<HTMLButtonElement>(null);
  useBackToClose(true, onSafe);
  return (
    <Dialog open onOpenChange={(open) => !open && onSafe()}>
      <DialogContent role="alertdialog" showCloseButton={false} data-flow-question={name} className="gap-0 p-5 sm:max-w-md" onOpenAutoFocus={(event) => { event.preventDefault(); first.current?.focus(); }}>
        <DialogTitle className="text-title font-semibold">{title}</DialogTitle>
        <DialogDescription asChild><div className="mt-1.5 text-body text-muted-foreground">{children}</div></DialogDescription>
        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          <Button ref={first} type="button" variant="ghost" size="sm" onClick={onSafe}>{safe}</Button>
          {others}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function EditorQuestions({ editor }: { editor: FlowEditor }) {
  const { question, unsaved, version, busy, answer, proposers } = editor;
  if (!question) return null;
  const name = editedName(editor);
  const keep = () => answer("keep");
  if (question.kind === "leave") {
    return (
      <Choice
        name="leave" title="Leave without saving?" safe="Keep editing" onSafe={keep}
        others={<><Button size="sm" variant="outline" disabled={busy} onClick={() => answer("drop")}>Discard changes</Button><Button size="sm" disabled={busy} onClick={() => answer("save")}>Save draft</Button></>}
      >
        You have {changes(unsaved)} {editor.kept ? "since the draft was saved" : "and no draft saved yet"}.{editor.refusal ? <span role="alert" className="mt-2 block text-[var(--plain-risk-fg)]">{editor.refusal}</span> : null}
      </Choice>
    );
  }
  if (question.kind === "discard") {
    return (
      <Choice name="discard" title="Discard this draft?" safe="Keep" onSafe={keep} others={<Button size="sm" variant="destructive" disabled={busy} onClick={() => answer("discard")}>Discard draft</Button>}>
        {version === null ? `${name} was never published, so the flow goes with it.${proposers.length ? ` So does what ${proposers.join(" and ")} proposed for it, which is dismissed.` : ""}` : `${name} goes back to v${version}. Agents were never given the draft.`}
      </Choice>
    );
  }
  if (question.kind === "gone") {
    return (
      <Choice
        name="gone" title={`${name} was removed on another device`} safe="Not now" onSafe={keep}
        others={<><Button size="sm" variant="outline" disabled={busy} onClick={() => answer("drop")}>Let it go</Button><Button size="sm" disabled={busy} onClick={() => answer("copy")}>Keep it as a new flow</Button></>}
      >
        You have {changes(unsaved)} nobody saved. Keep your work as a new flow, which starts as a draft and applies to nothing, or let it go with the old one.
      </Choice>
    );
  }
  return (
    <Choice
      name="conflict" title={question.draft ? "Someone saved this draft on another device" : "This flow changed on another device"} safe="Not now" onSafe={keep}
      others={<><Button size="sm" variant="outline" disabled={busy} onClick={() => answer("reload")}>Reload it</Button><Button size="sm" disabled={busy} onClick={() => answer("copy")}>Keep editing a copy</Button></>}
    >
      {question.draft ? "" : "A version was published, or its draft was discarded. "}Reload it, or keep editing a copy. Reloading drops your {changes(unsaved)}; a copy is a flow of its own, and this one stays as it is.
    </Choice>
  );
}
