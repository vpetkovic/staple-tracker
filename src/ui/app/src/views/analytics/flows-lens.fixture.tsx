/** The Flows lens over one answer, for `flows-lens.test.tsx`, which mounts it in Chromium. Not part of the app: nothing imports it. */
import { createRoot } from "react-dom/client";
import type { FlowsReport } from "@/lib/analytics-api";
import { FlowPicker } from "./FlowPicker";
import { FlowsLens } from "./FlowsLens";

const opened: unknown[] = [];
Object.assign(window, { opened });
const { report, flow } = window as unknown as { report: FlowsReport; flow?: string };

createRoot(document.getElementById("root") as HTMLElement).render(
  <main>
    <FlowPicker flows={report.flows} value={{ flow }} onChange={(next) => opened.push(["pick", next])} className="" />
    <FlowsLens report={report} problem={null} onRetry={() => {}} period={{ preset: "30d" }} onOpenFigure={(figure) => opened.push(["figure", figure])} onOpenTicket={(workspace, ref) => opened.push(["ticket", workspace, ref])} />
  </main>,
);
