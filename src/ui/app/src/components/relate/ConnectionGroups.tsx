import { Ellipsis, Plus } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SectionHeading } from "@/detail/parts";
import { personActor } from "@/detail/parts/person";
import { AgreeContract, SourceDialog } from "@/detail/SourceCard";
import { editCheckpoint, saveRelation, type Connections } from "@/lib/api";
import { labEnabled } from "@/lib/labs";
import { describeRefusal } from "@/lib/refusal";
import { useSession } from "@/lib/session";
import { openRelate } from "@/lib/shell-events";
import type { IssueDetail, PillState, RevisionPill } from "@/lib/types";
import { Rev, toneOfWords, VerdictDot } from "@/components/coordination/standing";
import { useUnifiedWorkflow } from "@/lib/unified-workflow";
import { checkpointState, LineSample } from "./LineSample";
import { NarrowWatches, WatchesChips } from "./WatchesEditor";

/** A contract or may-affect row carries where it stands (STA-797): its pill and verdict. Absent from an older server. */
type Standing = Partial<{ pill: RevisionPill; state: PillState; compatibility: string; speculative: boolean }>;
type Link = Connections["incoming"][number] & Standing;
type Props = { detail: IssueDetail; links: Connections };
const states = { agreed: "Agreed", pending: "Not agreed yet", revoked: "Revoked", cancelled: "Cancelled",
  unknown: "Unknown source", unknown_status: "Unknown status", conflict: "Sync conflict" };

export function RelationActions({ detail }: { detail: IssueDetail }) {
  const session = useSession();
  const unified = useUnifiedWorkflow();
  // Nothing new may name a voided record, nor may it agree to anything.
  if (!unified || detail.issue.voided || !labEnabled(session.labs, "coordination", detail.workspace)) return null;
  return <div className="flex flex-wrap gap-2">
    {detail.issue.kind !== "milestone" && detail.issue.kind !== "idea" &&
      <Button variant="outline" size="sm" onClick={() => openRelate({ workspace: detail.workspace, ref: detail.issue.id })}><Plus aria-hidden />Relate</Button>}
    <AgreeContract key={detail.issue.id} detail={detail} />
  </div>;
}

export function LinkMenu({ detail, link, reverse = false, onNarrow }: { detail: IssueDetail; link: Link; reverse?: boolean; onNarrow?: () => void }) {
  const session = useSession();
  const [error, setError] = useState("");
  // The menu gives focus back to its trigger as it closes; Narrow keeps it in its popover instead.
  const narrowing = useRef(false);
  const owner = reverse ? link.workspace : detail.workspace;
  if (!owner || !labEnabled(session.labs, "coordination", owner)) return null;
  const served = !!link.workspace && session.workspaces.some(ws => ws.slug === link.workspace);
  const consumer = reverse ? link.issueId : detail.issue.id;
  const workspace = reverse ? detail.workspace : link.workspace;
  async function remove() {
    setError("");
    try {
      await saveRelation("remove", { ws: owner!, consumer, producer: reverse ? detail.issue.identifier : link.issueId,
        expectedProducerId: reverse ? detail.issue.id : link.issueId, type: link.type, actor: personActor() });
      session.refresh();
    } catch (failure) { setError(describeRefusal(failure).message); }
  }
  return <div>
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label={"Actions for " + link.identifier}><Ellipsis aria-hidden /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end" onCloseAutoFocus={event => { if (narrowing.current) { event.preventDefault(); narrowing.current = false; } }}>
        {served && <DropdownMenuItem onSelect={() => session.open(link.workspace!, link.issueId)}>Open</DropdownMenuItem>}
        {served && workspace && <DropdownMenuItem onSelect={() => openRelate({ workspace: owner, ref: consumer, change: {
          producer: workspace + "/" + (reverse ? detail.issue.id : link.issueId), type: link.type,
        } })}>Change relation</DropdownMenuItem>}
        {onNarrow && <DropdownMenuItem onSelect={() => { narrowing.current = true; onNarrow(); }} data-narrow-item="">Narrow what it watches</DropdownMenuItem>}
        <DropdownMenuItem onSelect={remove}>Remove relation</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    {error && <p role="alert" className="text-caption text-destructive">{error}</p>}
  </div>;
}

/**
 * What a contract or may-affect row watches, and the editor behind it. From the ticket that uses
 * the source (Uses) the edge is this ticket's; from the source (Used by) it is the other ticket's.
 */
function scopeOf(detail: IssueDetail, link: Link, reverse: boolean) {
  if (link.type !== "contract" && link.type !== "may-affect") return null;
  if (!reverse) {
    const use = detail.uses?.find(item => item.ref === link.identifier && (!link.workspace || !item.workspace || item.workspace === link.workspace));
    if (!use || (use.kind !== "paths" && use.kind !== "tags")) return null;
    return { ws: detail.workspace, consumer: detail.issue.identifier, producer: link.identifier, paths: use.watches, suggestions: use.sourceTracks ?? [] };
  }
  const definition = detail.producer?.source?.definition;
  if (!link.workspace || !definition || (definition.kind !== "paths" && definition.kind !== "tags")) return null;
  const user = detail.producer?.usedBy.find(item => item.identifier === link.identifier) as { watches?: string[] } | undefined;
  return { ws: link.workspace, consumer: link.identifier, producer: detail.issue.identifier, paths: user?.watches ?? [],
    suggestions: definition.kind === "paths" ? definition.paths : [] };
}

function CheckpointMenu({ detail, cp }: { detail: IssueDetail; cp: Connections["checkpoints"][number] }) {
  const session = useSession();
  const [error, setError] = useState("");
  if (!labEnabled(session.labs, "coordination", cp.workspace)) return null;
  async function remove() {
    setError("");
    try {
      await editCheckpoint({ ws: cp.workspace, ref: cp.milestoneId, checkpoint: cp.criterionId, ticket: detail.issue.id,
        repositoryId: cp.repositoryId, baseRevision: cp.revision, action: "rm", actor: personActor() });
      session.refresh();
    } catch (failure) { setError(describeRefusal(failure).message); }
  }
  return <div>
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label={"Actions for checkpoint " + cp.position}><Ellipsis aria-hidden /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => session.open(cp.workspace, cp.milestoneId)}>Open milestone</DropdownMenuItem>
        <DropdownMenuItem onSelect={remove}>Remove relation</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    {error && <p role="alert" className="text-caption text-destructive">{error}</p>}
  </div>;
}

export function ConnectionGroups({ detail, links }: Props) {
  const session = useSession();
  const [update, setUpdate] = useState(false);
  const [narrowing, setNarrowing] = useState<string | null>(null);
  const source = detail.producer;
  const verified = links.checkpoints.filter(item => item.linked);
  function group(title: string, type: Link["type"], reverse: boolean) {
    const rows: Link[] = (reverse ? links.outgoing : links.incoming).filter(row => row.type === type);
    if (!rows.length) return null;
    const usedBy = type === "contract" && reverse && source;
    return <section aria-label={title}>
      <SectionHeading action={usedBy && <div className="flex items-center gap-2 text-caption">
        {states[usedBy.state]}
        {!usedBy.source && usedBy.state === "pending" && labEnabled(session.labs, "coordination", detail.workspace) &&
          <Button size="xs" variant="link" onClick={() => setUpdate(true)}>Agree contract</Button>}
        {usedBy.source && !usedBy.contested && !usedBy.unsupported && usedBy.state !== "cancelled" && usedBy.state !== "unknown_status" && labEnabled(session.labs, "coordination", detail.workspace) &&
          <Button size="xs" variant="link" onClick={() => setUpdate(true)}>Update source</Button>}
      </div>}><span className="flex items-center gap-2"><LineSample type={type} />{title}</span></SectionHeading>
      <ul className="divide-y overflow-hidden rounded-xl border bg-surface-raised">
        {rows.map(link => <li key={link.workspace + "/" + link.issueId} className="flex items-center gap-2 pr-2">
          <button type="button" className="focus-ring-inset min-h-11 min-w-0 flex-1 px-3 py-2 text-left enabled:hover:bg-surface-hover"
            disabled={!link.workspace || (session.mode !== "hub" && link.workspace !== detail.workspace)}
            onClick={() => session.open(link.workspace!, link.issueId)}>
            <span className="block truncate text-body">{link.source ?? link.title ?? link.identifier}</span>
            <span className="block truncate text-caption text-text-secondary">
              {link.workspace ? [link.identifier, link.source && link.title, link.workspace, link.agreement ? states[link.agreement] : link.status, link.watches].filter(Boolean).join(" · ") : "Not on this computer"}
            </span>
          </button>
          {link.pill ? <Rev pill={link.pill} /> : null}
          {link.compatibility ? (
            <span className="flex shrink-0 items-center gap-1 text-caption text-text-secondary" data-connection-verdict={link.state}>
              <VerdictDot tone={toneOfWords(link.compatibility)} />
              {link.compatibility.split(" · ")[0]}
              {link.speculative ? <span className="text-text-tertiary"> · speculative</span> : null}
            </span>
          ) : null}
          {(() => {
            const scope = scopeOf(detail, link, reverse);
            const key = (reverse ? "by:" : "uses:") + link.workspace + "/" + link.issueId;
            if (!scope) return <LinkMenu detail={detail} link={link} reverse={reverse} />;
            const editable = labEnabled(session.labs, "coordination", scope.ws);
            return <>
              <NarrowWatches ws={scope.ws} consumer={scope.consumer} producer={scope.producer} type={link.type as "contract" | "may-affect"}
                paths={scope.paths} suggestions={scope.suggestions} ticket={scope.consumer} onSaved={() => session.refresh()}
                open={narrowing === key} onOpenChange={open => setNarrowing(open && editable ? key : null)}
                trigger={<button type="button" className="focus-ring max-w-28 shrink-0 rounded-sm text-left sm:max-w-40" aria-label={`What ${scope.consumer} watches`}
                  disabled={!editable} data-connection-watches={link.identifier}>
                  <WatchesChips paths={scope.paths} />
                </button>} />
              <LinkMenu detail={detail} link={link} reverse={reverse} onNarrow={editable ? () => setNarrowing(key) : undefined} />
            </>;
          })()}
        </li>)}
      </ul>
    </section>;
  }
  return <>
    {group("Uses", "contract", false)}
    {group("Used by", "contract", true)}
    {verified.length > 0 && <section aria-label="Verified with">
      <SectionHeading><span className="flex items-center gap-2"><LineSample type="verified-with" />Verified with</span></SectionHeading>
      <ul className="divide-y overflow-hidden rounded-xl border bg-surface-raised">
        {verified.map(cp => <li key={cp.workspace + cp.criterionId} className="flex items-center pr-2">
          <button type="button" onClick={() => session.open(cp.workspace, cp.milestoneId)}
            className="focus-ring-inset flex min-h-11 min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left hover:bg-surface-hover">
            <span className="rounded-full border px-2 text-caption">{cp.position}</span>
            <span className="min-w-0 flex-1"><span className="block truncate text-body">{cp.text}</span>
              <span className="block truncate text-caption text-text-secondary">{cp.milestone} · {cp.title}</span></span>
            <span className="text-caption text-text-secondary">{checkpointState[cp.state]}</span>
          </button>
          <CheckpointMenu detail={detail} cp={cp} />
        </li>)}
      </ul>
    </section>}
    {group("May affect", "may-affect", true)}
    {group("May be affected by", "may-affect", false)}
    {update && source && <SourceDialog detail={detail} view={source} mode={source.source ? "set" : "agree"} close={() => setUpdate(false)} />}
  </>;
}
