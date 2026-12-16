/**
 * Where a chip goes, what the palette and the lens keys do, a feature's or a milestone's compact
 * track in its drawer, and a started feature's one action on its page (unified workflow). Each
 * with the experiment off as well, where it is exactly what it was. Invented refs only.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { issueCommand } from "@/components/command-palette/commands";
import { lensForDigit } from "@/components/nav/LensControl";
import { SessionContext, type StapleSession } from "@/lib/session";
import { statusCategory } from "@/lib/settings";
import type { IssueRow, IssueStatus } from "@/lib/types";
import { fakeSession } from "@/views/fake-session";
import { openMilestoneMarker } from "@/views/tree/milestone-marker";
import { detail, issue } from "../detail-fixture";
import { useIssueActions } from "../IssueActions";
import { CompactTrack } from "./CompactTrack";
import { Primary } from "./RecordPage";
import { compactCheckpointWords, compactTrackWords, featureTrack } from "./record-model";

const ON: StapleSession["labs"] = { computer: { unifiedWorkflow: true }, workspaces: {} };
const OFF: StapleSession["labs"] = { computer: { unifiedWorkflow: false }, workspaces: {} };

function recorder(labs: StapleSession["labs"]) {
  const calls: string[] = [];
  return {
    calls,
    session: {
      mode: "hub" as const,
      ws: "",
      labs,
      setWs: (slug: string) => calls.push(`ws:${slug}`),
      focusMilestone: (ref: string | null) => calls.push(`milestones:${ref}`),
      openHorizon: (workspace: string, ref: string) => calls.push(`plan:${workspace}/${ref}`),
      open: (workspace: string, ref: string) => calls.push(`open:${workspace}/${ref}`),
    },
  };
}

describe("a row's milestone chip and horizon ◇", () => {
  it("opens the milestone's page with the experiment on, in its own workspace, from All workspaces", () => {
    const on = recorder(ON);
    openMilestoneMarker(on.session, "acme", "APP-20", false);
    expect(on.calls).toEqual(["open:acme/APP-20"]);
  });

  it("opens the Milestones view on it with the experiment off, as before", () => {
    const off = recorder(OFF);
    openMilestoneMarker(off.session, "acme", "APP-20", false);
    expect(off.calls).toEqual(["ws:acme", "milestones:APP-20"]);
  });

  it("opens Features › Roadmap at the horizon either way", () => {
    for (const labs of [ON, OFF]) {
      const both = recorder(labs);
      openMilestoneMarker(both.session, "acme", "APP-2", true);
      expect(both.calls).toEqual(["plan:acme/APP-2"]);
    }
  });
});

describe("a palette result", () => {
  const row = (kind: string): IssueRow => ({ workspace: "acme", issue: issue({ identifier: "APP-9", title: "Checkout flow", kind, status: "in_progress" }) }) as IssueRow;

  it("goes straight to a feature's or a milestone's page with the experiment on", () => {
    expect(issueCommand(row("epic"), false, true).action).toEqual({ type: "open", workspace: "acme", ref: "APP-9", page: true });
    expect(issueCommand(row("milestone"), false, true).action).toEqual({ type: "open", workspace: "acme", ref: "APP-9", page: true });
  });

  it("opens a task as the drawer, and everything as the drawer with the experiment off", () => {
    expect(issueCommand(row("task"), false, true).action).toEqual({ type: "open", workspace: "acme", ref: "APP-9" });
    expect(issueCommand(row("epic"), false).action).toEqual({ type: "open", workspace: "acme", ref: "APP-9" });
    expect(issueCommand(row("epic"), false, false).action).toEqual({ type: "open", workspace: "acme", ref: "APP-9" });
  });
});

describe("1 to 9 on a page with a lens control", () => {
  const items = [{ id: "ideas", label: "Ideas" }, { id: "horizons", label: "Roadmap" }, { id: "timeline", label: "Timeline" }];
  const key = (k: string, over: Partial<KeyboardEvent> = {}) => ({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, defaultPrevented: false, ...over });

  it("chooses that lens", () => {
    expect(lensForDigit(key("1"), items)?.id).toBe("ideas");
    expect(lensForDigit(key("3"), items)?.id).toBe("timeline");
  });

  it("is nothing past the last lens, with a modifier, or once the record page took the key", () => {
    expect(lensForDigit(key("4"), items)).toBeNull();
    expect(lensForDigit(key("0"), items)).toBeNull();
    expect(lensForDigit(key("2", { metaKey: true }), items)).toBeNull();
    expect(lensForDigit(key("2", { altKey: true }), items)).toBeNull();
    expect(lensForDigit(key("2", { defaultPrevented: true }), items)).toBeNull();
  });
});

describe("the drawer's compact track", () => {
  const epic = detail({
    workspace: "acme",
    issue: issue({ identifier: "APP-9", title: "Checkout flow", kind: "epic", status: "in_progress" }),
    children: [issue({ id: "c1", identifier: "APP-10", status: "done" }), issue({ id: "c2", identifier: "APP-11", status: "todo" }), issue({ id: "c3", identifier: "APP-12", status: "todo" })],
    timing: { ...detail().timing, childStatusCounts: { backlog: 0, todo: 2, in_progress: 0, in_review: 0, awaiting_approval: 0, blocked: 0, done: 1, cancelled: 0 } },
  });

  it("is the glyph, the state and its figure on one line", () => {
    expect(compactTrackWords(featureTrack(epic, statusCategory))).toEqual({ state: "Started", figure: "1 of 3 tasks done" });
    const html = renderToStaticMarkup(<CompactTrack detail={epic} />);
    expect(html).toContain('data-detail-compact-track="feature"');
    expect(html).toContain("data-track-glyph");
    expect(html).toContain(">Started</span>");
  });

  it("says a milestone's checkpoints met", () => {
    expect(compactCheckpointWords({ markers: [], met: 2, total: 5, collapsed: false, target: null })).toBe("2 of 5 checkpoints met");
    expect(compactCheckpointWords({ markers: [], met: 0, total: 0, collapsed: false, target: null })).toBe("No checkpoints yet");
  });

  it("is nothing for a task", () => {
    expect(renderToStaticMarkup(<CompactTrack detail={detail()} />)).toBe("");
  });
});

describe("a feature page's one action", () => {
  function draw(status: IssueStatus) {
    const record = detail({ workspace: "acme", issue: issue({ identifier: "APP-9", kind: "epic", status }) });
    function Harness() {
      const controller = useIssueActions(() => {});
      return <Primary detail={record} kind="feature" controller={controller} />;
    }
    return renderToStaticMarkup(
      <SessionContext.Provider value={fakeSession({ labs: ON })}>
        <Harness />
      </SessionContext.Provider>,
    );
  }

  it("is Queue on a started feature, not Mark done", () => {
    const html = draw("in_progress");
    expect(html).toContain('data-primary="queue"');
    expect(html).toContain("Queue");
    expect(html).not.toContain("Mark done");
  });

  it("is Restore on a dropped one, as before", () => {
    expect(draw("cancelled")).toContain("Restore");
  });
});
