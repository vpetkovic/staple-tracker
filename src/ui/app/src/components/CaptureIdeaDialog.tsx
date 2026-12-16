/**
 * NEW IDEA — the create menu's third item and the `I` key, while the unified workflow is on.
 *
 * An idea is a feature to think through first: it needs only a title, and it lands in Features ›
 * Ideas as Raw, exactly as the capture field at the top of Raw makes one (the same plan write,
 * `/api/plan/capture`, recorded as the person's). Nothing else is asked, so starting one costs a
 * title and Enter. On All workspaces the dialog asks which workspace first, as New task does, and
 * remembers the answer the same way.
 *
 * What was captured opens in the drawer, the way a created task does: making a thing and then
 * having to find it is what makes a create dialog feel like a form.
 */
import { useState } from "react";
import { GuardRefusal } from "@/components/GuardRefusal";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { personActor } from "@/detail/parts/person";
import { planWrite } from "@/lib/api";
import { describeRefusal, type Refusal } from "@/lib/refusal";
import { useSession } from "@/lib/session";
import { asksForWorkspace, defaultTargetWorkspace, loadRememberedWorkspace, rememberWorkspace } from "@/lib/session-workspace";
import { PHONE_SHEET_CLASS } from "./CreateIssueDialog";

export function CaptureIdeaDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const session = useSession();
  const [ws, setWs] = useState(() => defaultTargetWorkspace(session, loadRememberedWorkspace()));
  const asksWhere = asksForWorkspace(session);
  const [missingWorkspace, setMissingWorkspace] = useState(false);
  const [title, setTitle] = useState("");
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (busy || title.trim() === "") return;
    if (ws === "") {
      setMissingWorkspace(true);
      return;
    }
    setBusy(true);
    setRefusal(null);
    try {
      const result = await planWrite("capture", { ws, actor: personActor() ?? "ui", title: title.trim() });
      if (asksWhere) rememberWorkspace(ws);
      session.refresh();
      const idea = result.idea?.idea;
      if (idea) session.open(ws, idea.identifier ?? idea.number ?? idea.id);
      onOpenChange(false);
    } catch (caught) {
      setRefusal(describeRefusal(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-capture-idea-dialog className={`sm:max-w-md ${PHONE_SHEET_CLASS}`}>
        <DialogHeader>
          <DialogTitle>New idea</DialogTitle>
          <DialogDescription>A feature to think through first. It starts in Features › Ideas, as Raw.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {asksWhere ? (
            <div className="grid gap-1.5" data-capture-idea-workspace-field>
              <Label htmlFor="capture-idea-workspace">Workspace</Label>
              <Select
                value={ws || undefined}
                onValueChange={(next) => {
                  setWs(next);
                  setMissingWorkspace(false);
                }}
              >
                <SelectTrigger
                  id="capture-idea-workspace"
                  data-capture-idea-workspace
                  aria-invalid={missingWorkspace || undefined}
                  aria-describedby={missingWorkspace ? "capture-idea-workspace-missing" : undefined}
                  className="w-full"
                >
                  <SelectValue placeholder="Choose where this idea goes" />
                </SelectTrigger>
                <SelectContent position="popper" align="start">
                  {session.workspaces.map((workspace) => (
                    <SelectItem key={workspace.slug} value={workspace.slug}>
                      {workspace.slug}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {missingWorkspace ? (
                <p id="capture-idea-workspace-missing" role="alert" className="text-[12px] text-destructive">
                  Choose which workspace this idea goes in.
                </p>
              ) : null}
            </div>
          ) : null}
          <div className="grid gap-1.5">
            <Label htmlFor="capture-idea-title">Title</Label>
            <Input
              id="capture-idea-title"
              data-capture-idea-title
              autoFocus
              value={title}
              placeholder="What could be better?"
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>
          {refusal ? (
            <div className="rounded-md border border-[var(--status-task-blocked)]/40 bg-[var(--status-task-blocked)]/5 p-3">
              <GuardRefusal refusal={refusal} onDismiss={() => setRefusal(null)} />
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" data-capture-idea-submit disabled={busy || title.trim() === ""}>
              {busy ? "Capturing…" : "Capture idea"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
