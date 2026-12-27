import { useState, type FormEvent } from "react";
import { GuardRefusal } from "@/components/GuardRefusal";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { personActor } from "@/detail/parts/person";
import { resolvePickupHold } from "@/lib/api";
import { describeRefusal, type Refusal } from "@/lib/refusal";
import type { AttentionRow } from "@/lib/types";

/** A hold is independent of status. The store records this note and lifts the hold together. */
export function ResolveHold({ row, onOpen, onChanged }: { row: AttentionRow; onOpen: () => void; onChanged: () => void }) {
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Refusal | null>(null);
  const { issueId, statusVersion, mine, hold } = row.triage ?? {};
  if (!hold || mine === false || !issueId || statusVersion === undefined) return null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!note.trim() || pending) return;
    setPending(true);
    setError(null);
    try {
      await resolvePickupHold({ ws: row.workspace, issueId, statusVersion, comment: note.trim(), actor: personActor() });
      onChanged();
    } catch (failure) {
      setError(describeRefusal(failure));
      setPending(false);
    }
  };
  return (
    <form data-inbox-hold="" className="col-span-full grid gap-2 py-2" onSubmit={submit} onClick={e => e.stopPropagation()}>
      <Button type="button" variant="outline" className="justify-self-start" onClick={onOpen}>Open {row.ref}</Button>
      <label className="grid gap-1 text-label">
        How was the hold on {row.ref} resolved?
        <Textarea value={note} required disabled={pending} onChange={e => setNote(e.target.value)} placeholder="Record the resolution" />
      </label>
      <p className="text-label text-text-secondary">This lifts the pickup hold. Other blockers and approvals still apply.</p>
      {error && <GuardRefusal refusal={error} />}
      <Button className="justify-self-start" type="submit" disabled={pending || !note.trim()}>
        {pending ? "Resolving…" : "Save note and lift hold"}
      </Button>
    </form>
  );
}
