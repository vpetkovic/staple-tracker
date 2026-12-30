import { CalendarDays, Diamond, Network } from "lucide-react";
import type { ReactNode } from "react";
import { StatusIcon } from "@/components/task-list/StatusIcon";
import { openRecordPage } from "@/lib/record-page";
import { useSession } from "@/lib/session";
import { statusLabel } from "@/lib/settings";
import { unifiedWorkflowOn } from "@/lib/unified-workflow";
import { dayLabel } from "@/views/plan/plan-model";
import { DetailEmptyState, DetailRow, DetailRows, SectionHeading } from "../parts";
import { STATE_WORDS, planRecordOf } from "../plan-record";
import { useTicketViewState } from "../view-state";
import { ConnectionsView, MapTab } from "./MapTab";
import type { TabProps } from "./registry";

export function IdeaConnectionsTab(props: TabProps) {
  const { detail, workspace, holdScroll } = props;
  const session = useSession();
  const [{ connections: { lens } }, update] = useTicketViewState(workspace, detail.issue.id);
  const record = planRecordOf(detail);
  if (!record) return null;
  const { parent, horizon, children, linked, exploration = [] } = record;
  const unified = unifiedWorkflowOn(session.labs);
  const open = (ref: string) => session.open(workspace, ref);
  const openFeature = (ref: string, title: string) => unified ? openRecordPage(session, workspace, ref, { crumb: { noun: "Features", title } }) : open(ref);
  const openHorizon = (ref: string) => {
    if (!unified) return open(ref);
    session.close();
    session.openHorizon(workspace, ref);
  };
  const parts = [
    horizon && "On " + horizon.name,
    children.length ? children.length + (children.length === 1 ? " sub-idea" : " sub-ideas") : null,
    linked.length ? linked.length + " linked" : null,
    exploration.length ? exploration.length + (exploration.length === 1 ? " piece of research" : " pieces of research") : null,
  ].filter(Boolean);
  const empty = !parent && !parts.length;
  const showMap = unified && lens === "map";
  return (
    <div data-idea-connections={record.idea.id}>
      <ConnectionsView {...props} canMap={unified} showMap={showMap} setLens={next => {
        if (next === lens) return;
        holdScroll?.();
        update({ connections: { lens: next } });
      }} summary={parts.join(" · ") || (parent ? "Part of " + parent.title : "Nothing is connected to this idea.")}>
        {showMap ? <MapTab {...props} /> : <>
          {empty && <DetailEmptyState form="block" icon={<Network />} title="Nothing is attached yet">
            {unified ? "Add a parent, roadmap milestone, sub-idea, linked work or research in Features." : "Add a parent, horizon, sub-idea, linked work or research in Plan."}
          </DetailEmptyState>}
          {parent && <Group label="Part of">
            <DetailRow lead={<Diamond aria-hidden className="size-4" />} title={parent.title} reference={parent.identifier}
              onClick={() => openFeature(parent.identifier ?? parent.id, parent.title)} data-idea-connection="parent" />
          </Group>}
          {horizon && <Group label={unified ? "Roadmap" : "Horizon"}>
            <DetailRow lead={<CalendarDays aria-hidden className="size-4" />} title={horizon.name}
              sub={horizon.date ? dayLabel(horizon.date) : null} meta={STATE_WORDS[horizon.state]?.toLowerCase()}
              onClick={() => openHorizon(horizon.identifier)} data-idea-connection="horizon" />
          </Group>}
          {children.length > 0 && <Group label="Sub-ideas" count={children.length}>
            {children.map(child => (
              <DetailRow key={child.id} title={child.title} lead={<Diamond aria-hidden className="size-4" />}
                reference={child.number ?? child.identifier} meta={STATE_WORDS[child.state]?.toLowerCase()}
                onClick={() => openFeature(child.identifier ?? child.id, child.title)} data-idea-connection="child" />
            ))}
          </Group>}
          {([["Linked work", linked, "link"], ["Research and proofs of concept", exploration, "research"]] as const)
            .map(([label, links, kind]) => links.length > 0 && (
              <Group key={kind} label={label} count={links.length}>
                {links.map(link => (
                  link.missing ? <DetailRow key={link.id} title={link.title || link.id} meta="missing" data-idea-connection={kind} /> :
                  <DetailRow key={link.id} title={link.title} reference={link.identifier}
                    lead={<StatusIcon status={link.status} className="size-4" />}
                    meta={statusLabel(link.status)}
                    onClick={() => open(link.identifier)} data-idea-connection={kind} />
                ))}
              </Group>
            ))}
        </>}
      </ConnectionsView>
    </div>
  );
}

function Group({ label, count, children }: { label: string; count?: number; children: ReactNode }) {
  return <section aria-label={label}>
    <SectionHeading count={count}>{label}</SectionHeading>
    <DetailRows>{children}</DetailRows>
  </section>;
}
