/**
 * Where the record page sits: inside the content card's <main>, over the view, which stays
 * mounted underneath (and inert) so Back to drawer returns to the same list at the same scroll.
 * Only while the unified workflow is on, a ticket is open and the address says page
 * (lib/record-page.ts). The page itself loads on demand, as the drawer does.
 */
import { useLayoutEffect } from "react";
import { lazyNamed } from "@/lib/lazy";
import { bindRecordPage, useRecordPage } from "@/lib/record-page";
import { useSession } from "@/lib/session";
import { unifiedWorkflowOn } from "@/lib/unified-workflow";

const Page = lazyNamed(() => import("./RecordPage"), "RecordPage", <div className="absolute inset-0 z-20 bg-card" data-record-page-loading="" />);

export function RecordPageMount() {
  const session = useSession();
  const page = useRecordPage();
  const current = session.selection;
  const selection = current && (page?.record ?? current);
  useLayoutEffect(() => {
    if (page && current) bindRecordPage(current);
  }, [page, current]);
  if (!unifiedWorkflowOn(session.labs) || page === null || selection === null) return null;
  return <Page.Component key={`${selection.workspace}:${selection.ref}`} selection={selection} page={page} />;
}
