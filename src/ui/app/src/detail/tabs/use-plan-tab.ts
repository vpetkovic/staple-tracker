import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { getPlan } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useResource } from "@/lib/useStaple";
import { onScaffoldRequest, planRecordOf, takeScaffoldArrival, usePlanWrite, type PlanWrite } from "../plan-record";
import { localDay } from "../record/feature-timeline-model";
import type { PlanSectionId } from "./plan-tab-model";
import type { TabProps } from "./registry";

export function usePlanTab({ detail, workspace, onAuthError, refresh }: TabProps) {
  const record = planRecordOf(detail);
  const session = useSession();
  const plan = useResource(() => getPlan({ ws: workspace }), [workspace, session.version], onAuthError, workspace, false, { stable: true });
  const [notice, setNotice] = useState("");
  const { write, refusal } = usePlanWrite(workspace, refresh, setNotice);
  const [scaffoldOpen, setScaffoldOpen] = useState(() => (record ? takeScaffoldArrival(record.idea.id) : false));
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const stick = useTabStripHeight(rootRef);
  // The header's Scaffold opens the preview here: it is never a one-click write.
  useEffect(
    () =>
      onScaffoldRequest(() => {
        if (record) takeScaffoldArrival(record.idea.id);
        setScaffoldOpen(true);
      }),
    [record],
  );
  const scaffold = async (fingerprint: string) => {
    if (!record) return;
    setBusy(true);
    if (await write("scaffold", { ref: record.idea.id, fingerprint })) setScaffoldOpen(false);
    setBusy(false);
  };
  const jump = (id: PlanSectionId) => jumpTo(rootRef.current, id);
  return {
    record, plan: plan.data ?? null, planError: plan.error, write, refusal, notice, rootRef, stick, jump,
    scaffold: { open: scaffoldOpen, onToggle: () => setScaffoldOpen(open => !open), onConfirm: scaffold, busy },
  };
}

/** The drawer's sticky tab strip's height: where the section chips stick, under it. */
function useTabStripHeight(rootRef: RefObject<HTMLElement | null>): number {
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const strip = rootRef.current?.closest("[data-detail-layout]")?.querySelector<HTMLElement>("[data-detail-tabs]");
    if (!strip || typeof ResizeObserver === "undefined") return;
    const measure = () => setHeight(strip.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [rootRef]);
  return height;
}

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** Scrolls a section (or its chip on the "Not written yet" line) to just under the stuck chips, and moves focus there. */
function jumpTo(root: HTMLElement | null, id: PlanSectionId): void {
  const target = root?.querySelector<HTMLElement>(`[data-plan-anchor="${id}"]`);
  const scroller = root?.closest<HTMLElement>(".staple-detail-scroll");
  const nav = root?.querySelector<HTMLElement>("[data-plan-section-nav]");
  if (!target || !scroller) return;
  const covered = (Number.parseFloat(root ? getComputedStyle(root).getPropertyValue("--plan-stick") : "0") || 0) + (nav?.offsetHeight ?? 0);
  const top = scroller.scrollTop + target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - covered - 12;
  scroller.scrollTo({ top: Math.max(0, top), behavior: reducedMotion() ? "auto" : "smooth" });
  target.focus({ preventScroll: true });
}

export function useDelivery(ideaId: string, write: PlanWrite) {
  const [open, setOpen] = useState(false);
  const today = localDay();
  const [on, setOn] = useState(today);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const mark = async () => {
    setBusy(true);
    if (await write("update", { ref: ideaId, delivered: { on, note } })) setOpen(false);
    setBusy(false);
  };
  return { open, setOpen, today, on, setOn, note, setNote, busy, mark };
}
