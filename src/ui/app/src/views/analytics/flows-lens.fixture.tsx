/** The Flows lens over one answer, for `flows-lens.test.tsx`, which mounts it in Chromium. Not part of the app: nothing imports it. */
import { createRoot } from "react-dom/client";
import type { FlowsReport } from "@/lib/analytics-api";
import { FlowPicker } from "./FlowPicker";
import { FlowsLens } from "./FlowsLens";

const opened: unknown[] = [];
Object.assign(window, { opened });
const report = (window as unknown as { report: FlowsReport }).report;

createRoot(document.getElementById("root") as HTMLElement).render(
  <main>
    <FlowPicker flows={report.flows} value={{}} onChange={(next) => opened.push(["pick", next])} className="" />
    <FlowsLens report={report} problem={null} onRetry={() => {}} period={{ preset: "30d" }} onOpenTickets={(label, tickets) => opened.push([label, tickets])} onOpenTicket={(workspace, ref) => opened.push([workspace, ref])} />
  </main>,
);
