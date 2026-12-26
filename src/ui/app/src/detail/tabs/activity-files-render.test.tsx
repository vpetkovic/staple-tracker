/**
 * The redesigned Activity and Files tabs on first render (STA-810 P4b).
 *
 * Server-rendered like tabs.test.tsx: no effects, no fetches. These pin what the design
 * decided — the composer on top, desk-sized controls reached at 44px, folded runs as one line,
 * pictures and recordings in one grid, and no raw UUID in an idea's attach command.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { issue } from "@/components/task-list/fixtures";
import { SessionContext, type StapleSession } from "@/lib/session";
import type { IssueAttachment, IssueComment, IssueDetail, IssueTiming } from "@/lib/types";
import { buildTimeline, foldTimelineRuns } from "../timeline";
import { ActivityTab, CommentRow, RunRow, clockList } from "./ActivityTab";
import { FilesTab, filesSummary, formatClock } from "./FilesTab";
import type { TabProps } from "./registry";

const timing = { subtreePlan: { estimatedSeconds: null, source: "none" } } as unknown as IssueTiming;

function detail(over: Partial<IssueDetail> = {}): IssueDetail {
  return {
    workspace: "staple",
    issue: issue({ identifier: "STA-50", title: "the focus" }),
    ancestors: [],
    children: [],
    blockedBy: [],
    blocks: [],
    comments: [],
    documents: [],
    attachments: [],
    instructions: [],
    crossBlockers: [],
    claim: null,
    timing,
    childrenTiming: {},
    gate: null,
    queuedBy: null,
    childrenQueued: [],
    ...over,
  };
}

const session = { open: () => {}, mode: "hub", version: 0, workspaces: [{ slug: "staple", prefix: "STA" }] } as unknown as StapleSession;

function render(Tab: (props: TabProps) => React.ReactNode, d: IssueDetail, labs?: Record<string, boolean>): string {
  const labbed = labs ? ({ ...session, labs: { computer: {}, workspaces: { staple: labs } } } as unknown as StapleSession) : session;
  return renderToStaticMarkup(
    <SessionContext.Provider value={labbed}>
      <Tab detail={d} workspace="staple" onAuthError={() => {}} refresh={() => {}} />
    </SessionContext.Provider>,
  );
}

const comment = (id: string, body: string): IssueComment => ({
  id,
  issueId: "id-50",
  author: "VP",
  authorType: "user",
  body,
  idempotencyKey: null,
  deletedAt: null,
  createdAt: new Date().toISOString(),
});

const file = (over: Partial<IssueAttachment>): IssueAttachment => ({
  id: "file-1",
  issueId: "id-50",
  filename: "shot.png",
  mediaType: "image/png",
  size: 1536,
  sha256: "abc",
  author: "ada",
  caption: null,
  byteSync: "inline",
  createdAt: "2026-09-01T22:13:04Z",
  ...over,
});

/** Every small control is drawn at desk size and reached at 44px by an invisible area. */
const reaches = (tag: string) => tag.includes("pointer-coarse:min-h-0") && tag.includes("pointer-coarse:before:-inset-y-2") && tag.includes("pointer-coarse:before:content-[");

describe("Activity", () => {
  it("draws the filters and the order at desk size, reached at 44px under a finger", () => {
    const html = render(ActivityTab, detail({ comments: [comment("c1", "hi")] }));
    const chips = html.match(/<button[^>]*data-activity-filter="[^"]+"[^>]*>/g) ?? [];
    expect(chips).toHaveLength(4);
    for (const chip of chips) expect(reaches(chip)).toBe(true);
    const order = html.match(/<button[^>]*data-activity-order="newest"[^>]*>/)?.[0] ?? "";
    expect(reaches(order)).toBe(true);
    expect(html).toContain("Newest first");
  });

  it("writes in a multi-line box that never zooms a phone, with its hint for a wide column only", () => {
    const html = render(ActivityTab, detail());
    const box = html.match(/<textarea[^>]*>/)?.[0] ?? "";
    expect(box).toContain('aria-label="Add a comment"');
    expect(box).toContain("text-[16px]");
    expect(box).toContain("md:text-[14px]");
    expect(html).toContain(">Markdown<");
    expect(html).toMatch(/hidden[^"]*@md:inline[^"]*">Enter sends · Shift\+Enter for a new line</);
  });

  it("says where the reader runs out when only the latest comments are loaded", () => {
    const comments = Array.from({ length: 3 }, (_, i) => comment(String(i), "note"));
    const html = render(ActivityTab, detail({ comments, commentPage: { total: 9, before: 6 } }));
    expect(html).toContain("Showing the latest 3 of 9 comments");
    // At the end of the timeline, not above it.
    expect(html.indexOf("data-activity-older")).toBeGreaterThan(html.lastIndexOf("data-timeline-kind"));
  });

  it("offers Retract on a comment only while the experiment is on, and Show retracted whenever something was", () => {
    const retracted = { comments: [{ ...comment("c2", "wrong"), deletedAt: new Date().toISOString(), retractedBy: "VP", retractionReason: "a guess" }], documents: [] };
    const off = render(ActivityTab, detail({ comments: [comment("c1", "hi")], retracted }), { retraction: false });
    expect(off).not.toContain("data-comment-retract");
    const on = render(ActivityTab, detail({ comments: [comment("c1", "hi")], retracted }), { retraction: true });
    expect(reaches(on.match(/<button[^>]*data-comment-retract[^>]*>/)?.[0] ?? "")).toBe(true);
    for (const html of [off, on]) {
      expect(html).toMatch(/<button[^>]*aria-pressed="false"[^>]*data-activity-retracted[^>]*>Show retracted/);
      expect(html).not.toContain(">wrong<");
    }
    expect(render(ActivityTab, detail({ comments: [comment("c1", "hi")] }), { retraction: true })).not.toContain("Show retracted");
  });

  it("draws a retracted comment struck through, with who, when and why, and Restore only when offered", () => {
    const [entry] = buildTimeline({
      comments: [{ ...comment("c2", "the cache is safe"), deletedAt: "2026-12-20T16:30:00Z", retractedBy: "Mira Lane", retractionReason: "wrong cache" }],
      events: [],
      revisions: [],
    });
    const row = (action?: () => void) => renderToStaticMarkup(<CommentRow entry={entry!} today={false} now={new Date("2026-12-21T12:00:00Z")} action={action} />);
    expect(row()).toContain("line-through");
    expect(row().replace(/<[^>]+>/g, "")).toMatch(/retracted.*the cache is safe.*Retracted by Mira Lane .*: wrong cache$/);
    expect(row()).not.toContain("data-comment-restore");
    expect(row(() => {})).toContain("data-comment-restore");
    expect(row(() => {})).not.toContain("data-comment-retract");
  });

  it("folds a run of checkpoints into one line with its times", () => {
    const at = (time: string) => new Date(`2026-12-20T${time}:00`).toISOString();
    const timeline = buildTimeline({
      comments: [],
      events: [],
      revisions: ["16:11", "16:16", "16:25"].map((time, i) => ({
        key: "worklog",
        revision: i + 1,
        author: "codex-verify",
        changeSummary: `step ${i + 1}`,
        createdAt: at(time),
      })),
    });
    const [run] = foldTimelineRuns([...timeline].reverse());
    expect(run!.entries).toHaveLength(3);
    const html = renderToStaticMarkup(
      <RunRow run={run!} today={false} now={new Date("2026-12-21T12:00:00")} workspace="staple" attachments={[]} />,
    );
    const text = html.replace(/<[^>]+>/g, "");
    expect(text).toBe("codex-verify saved 3 checkpoints · 4:11, 4:16 and 4:25 PM");
    expect(html).toContain('data-timeline-kind="checkpoint"');
  });

  it("folds a run of revisions into its documents and a count", () => {
    const timeline = buildTimeline({
      comments: [],
      events: [],
      revisions: [
        { key: "plan", revision: 1, author: "codex", changeSummary: null, createdAt: "2026-12-20T16:09:00Z" },
        { key: "spec", revision: 1, author: "codex", changeSummary: null, createdAt: "2026-12-20T16:09:30Z" },
      ],
    });
    const [run] = foldTimelineRuns(timeline);
    const html = renderToStaticMarkup(<RunRow run={run!} today={false} now={new Date()} workspace="staple" attachments={[]} />);
    expect(html.replace(/<[^>]+>/g, "")).toMatch(/^codex updated plan and spec · 2 revisions/);
  });

  it("lists a run's times compactly", () => {
    const iso = (h: number, m: number) => new Date(2026, 11, 20, h, m).toISOString();
    expect(clockList([iso(16, 25), iso(16, 11)])).toBe("4:11 and 4:25 PM");
    expect(clockList([iso(9, 5), iso(16, 25)])).toBe("9:05 AM and 4:25 PM");
    expect(clockList([iso(9, 0), iso(10, 0), iso(11, 0), iso(16, 25)])).toBe("9:00 AM – 4:25 PM");
  });
});

describe("Files", () => {
  const mixed = detail({
    attachments: [
      file({ id: "png", filename: "before.png", caption: "Before: the notice", mediaType: "image/png", size: 1024 * 400 }),
      file({ id: "mov", filename: "walk.webm", caption: "Walkthrough", mediaType: "video/webm", size: 1024 * 569 }),
      file({ id: "txt", filename: "local-results.txt", mediaType: "text/plain", size: 1024 * 12 }),
      file({ id: "htm", filename: "evidence.html", mediaType: "text/html", size: 1024 * 86 }),
    ],
  });

  it("puts pictures and recordings in one grid, two across on a phone and three on a desk", () => {
    const html = render(FilesTab, mixed);
    const grid = html.match(/<ul data-file-images=""[^>]*>/)?.[0] ?? "";
    expect(grid).toContain("grid-cols-2");
    expect(grid).toContain("@md:grid-cols-3");
    const cells = html.slice(html.indexOf("data-file-images"), html.indexOf("</ul>"));
    expect(cells).toContain('data-file="png"');
    expect(cells).toContain('data-file="mov"');
    expect(cells).not.toContain('data-file="txt"');
    // Each frame is reserved at 16:10 and breathes while its bytes are on the way.
    expect((cells.match(/aspect-\[16\/10\]/g) ?? []).length).toBe(2);
    expect(cells).toContain("motion-safe:animate-pulse");
    // The recording is a still with a play mark, never a second player in the page.
    expect(cells).toContain('aria-label="Play walk.webm"');
    expect(cells).not.toContain("<video");
    expect(cells).toContain('data-evidence-label="before"');
    expect(cells).toContain("line-clamp-2");
  });

  it("keeps Download and Open on the picture: on hover and focus at a desk, always under a finger", () => {
    const html = render(FilesTab, mixed);
    const shortcuts = html.match(/<span data-file-shortcuts=""[^>]*>/)?.[0] ?? "";
    expect(shortcuts).toContain("opacity-0");
    expect(shortcuts).toContain("group-hover/file:opacity-100");
    expect(shortcuts).toContain("group-focus-within/file:opacity-100");
    expect(shortcuts).toContain("pointer-coarse:opacity-100");
    const download = html.match(/<button[^>]*aria-label="Download before.png"[^>]*>/)?.[0] ?? "";
    expect(reaches(download)).toBe(true);
  });

  it("lists files with no picture as rows under Other files, with the total at the top", () => {
    const html = render(FilesTab, mixed);
    expect(html).toContain(">Other files<");
    expect(html).toContain('data-file-kind="text"');
    expect(html).toContain('<div data-file-row="" data-file-kind="other"');
    expect(html).toContain(`>${filesSummary(mixed.attachments!)}<`);
    const chip = html.match(/<button[^>]*data-file-filter="all"[^>]*>/)?.[0] ?? "";
    expect(reaches(chip)).toBe(true);
  });

  it("names an unpromoted idea by its idea number in the attach command, never by its id", () => {
    const id = "0e77fa01-5c3b-4c8e-9f4e-2d1b8a6c7e10";
    const idea = render(FilesTab, detail({ issue: issue({ id, identifier: id, ideaNumber: "I-STA-9" }) }));
    expect(idea).toContain("staple file attach I-STA-9 shot.png");
    expect(idea).not.toContain(id);
    const nameless = render(FilesTab, detail({ issue: issue({ id, identifier: id }) }));
    expect(nameless).not.toContain("staple file attach");
    expect(nameless).not.toContain(id);
  });

  it("prints a recording's length and the files' total as a person reads them", () => {
    expect(formatClock(42)).toBe("0:42");
    expect(formatClock(725)).toBe("12:05");
    expect(formatClock(3730)).toBe("1:02:10");
    expect(filesSummary([{ size: 1024 * 1024 * 2 }, { size: 1024 * 400 }])).toBe("2 files · 2.4 MiB");
    expect(filesSummary([{ size: 512 }])).toBe("1 file · 512 bytes");
  });
});
