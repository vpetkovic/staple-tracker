/**
 * V3 — the property grid's *model*.
 *
 * The grid is the first thing anyone reads in the new detail, and the thing most
 * likely to rot: rows get added by whoever needs one, in whatever order they were
 * thinking in, until it is a bag of fields. So the row set is computed by a pure
 * function and pinned here, and the component is left with nothing to decide.
 *
 * What is actually being defended:
 *   1. A stable spine. Assignee / Created / Updated are ALWAYS rows, empty or not,
 *      so the grid does not reflow into a different shape per issue.
 *   2. Optional rows only when they carry something. A grid of eleven em-dashes is
 *      worse than a grid of four facts.
 *   3. No clock arithmetic. Timestamps render as the server sent them.
 *
 * Imports are relative, not "@/…": there is no vitest config at the repo root, so
 * the app's `@` alias (src/ui/app/vite.config.ts) does not exist at test time.
 */
import { describe, expect, it } from "vitest";
import { detailFacts, factsShapeOf, formatWhen, planTimeOf, planTimeWords } from "./properties";
import type { IssueDetail, IssueTiming } from "../lib/types";
import type { IdeaDetailData } from "../lib/plan-types";
import { claim, detail, issue, timing } from "./detail-fixture";

const ids = (d: IssueDetail, mode: "workspace" | "hub" = "workspace") =>
  detailFacts(d, mode).map((fact) => fact.id);

const byId = (d: IssueDetail, id: string, mode: "workspace" | "hub" = "workspace") =>
  detailFacts(d, mode).find((fact) => fact.id === id);

describe("formatWhen", () => {
  it("renders the instant in local time WITH its zone, like the tooltips, never a bare UTC slice", () => {
    expect(formatWhen("2026-09-01T22:44:31Z", "UTC")).toBe("Sep 1, 2026, 10:44 PM UTC");
    // The same instant in New York is the evening before midnight, and says so.
    expect(formatWhen("2026-09-02T04:14:00Z", "America/New_York")).toBe("Sep 2, 2026, 12:14 AM EDT");
    expect(formatWhen("2026-09-01T22:44:31Z")).not.toBe("2026-09-01 22:44");
  });

  it("passes null through, so an absent date is absent rather than 'Invalid Date'", () => {
    expect(formatWhen(null)).toBeNull();
  });
});

describe("detailFacts — the spine", () => {
  it("always carries assignee, created and updated, however empty the issue", () => {
    expect(ids(detail())).toEqual(expect.arrayContaining(["assignee", "created", "updated"]));
  });

  it("keeps an empty assignee as a row with no value, not as a missing row", () => {
    const fact = byId(detail(), "assignee");
    expect(fact).toBeDefined();
    expect(fact?.value).toBeNull();
  });

  it("prefixes an assignee the way every other surface does", () => {
    expect(byId(detail({ issue: issue({ assignee: "vp" }) }), "assignee")?.value).toBe("@vp");
  });

  it("never emits a duplicate id, which would collide as a React key", () => {
    const all = ids(
      detail({
        issue: issue({ assignee: "vp", createdBy: "vp", startedAt: "2026-09-01T22:40:00Z", checkoutAgent: "v3-drawer" }),
        claim: claim(),
        documents: [{ issueId: "uuid-1", key: "plan", currentRevision: 3, title: null, updatedAt: "2026-09-01T22:44:31Z", instructions: false }],
      }),
      "hub",
    );
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("detailFacts — the conditional rows", () => {
  it("shows the workspace only in hub mode, where it disambiguates", () => {
    expect(ids(detail(), "workspace")).not.toContain("workspace");
    expect(ids(detail(), "hub")).toContain("workspace");
    expect(byId(detail(), "workspace", "hub")?.value).toBe("staple");
  });

  it("has no holder row when nobody holds the issue", () => {
    expect(ids(detail())).not.toContain("holder");
  });

  /**
   * The holder row is the one place the grid says something a timestamp cannot:
   * whether the agent sitting on this ticket is alive. It borrows claim.ts's
   * reading rather than recomputing one.
   */
  it("names the holder and how long they have been silent", () => {
    const fact = byId(
      detail({ issue: issue({ checkoutAgent: "v3-drawer" }), claim: claim({ idleSeconds: 2700 }) }),
      "holder",
    );
    expect(fact?.value).toContain("v3-drawer");
    expect(fact?.value).toContain("silent 45m");
  });

  it("still names the holder when the server sent no liveness reading", () => {
    const fact = byId(detail({ issue: issue({ checkoutAgent: "v3-drawer" }), claim: null }), "holder");
    expect(fact?.value).toBe("v3-drawer");
  });

  it("shows started only once the issue has started", () => {
    expect(ids(detail())).not.toContain("started");
    expect(ids(detail({ issue: issue({ startedAt: "2026-09-01T22:40:00Z" }) }))).toContain("started");
  });

  /**
   * Done and cancelled are different endings and the grid says which. Reusing one
   * "Closed" row for both would lose the only fact that distinguishes a shipped
   * ticket from an abandoned one.
   */
  it("labels a completion and a cancellation differently", () => {
    const done = byId(detail({ issue: issue({ status: "done", completedAt: "2026-09-02T09:00:00Z" }) }), "completed");
    expect(done?.label).toBe("Completed");
    const killed = byId(
      detail({ issue: issue({ status: "cancelled", cancelledAt: "2026-09-02T09:00:00Z" }) }),
      "cancelled",
    );
    expect(killed?.label).toBe("Cancelled");
  });

  it("counts documents and comments only when there are some", () => {
    expect(ids(detail())).not.toContain("documents");
    const populated = detail({
      documents: [
        { issueId: "uuid-1", key: "plan", currentRevision: 3, title: null, updatedAt: "2026-09-01T22:44:31Z", instructions: false },
        { issueId: "uuid-1", key: "worklog", currentRevision: 1, title: null, updatedAt: "2026-09-01T22:44:31Z", instructions: false },
      ],
      comments: [
        {
          id: "c1",
          issueId: "uuid-1",
          author: "vp",
          authorType: "user",
          body: "hi",
          idempotencyKey: null,
          deletedAt: null,
          createdAt: "2026-09-01T22:44:31Z",
        },
      ],
    });
    expect(byId(populated, "documents")?.value).toBe("2");
    expect(byId(populated, "comments")?.value).toBe("1");
  });
});

describe("detailFacts — the raw values behind More details", () => {
  it("leads with the reference and the status's own name, and ends with the internal id", () => {
    const facts = detailFacts(detail(), "workspace");
    expect(facts[0]).toMatchObject({ id: "identifier", value: "STA-88", mono: true });
    expect(facts[1]).toMatchObject({ id: "status", value: "in_progress", mono: true });
    expect(facts.at(-1)).toMatchObject({ id: "internalId", value: "uuid-1", mono: true });
  });

  it("shows the stored name, even the web app's default: raw facts are for exactly that", () => {
    expect(byId(detail({ issue: issue({ createdBy: "ui" }) }), "createdBy")?.value).toBe("ui");
  });

  it("never sets a person or a date in mono", () => {
    const d = detail({ issue: issue({ assignee: "vp", createdBy: "orchestrator", checkoutAgent: "v3-drawer", startedAt: "2026-09-01T22:40:00Z" }), claim: claim() });
    for (const id of ["assignee", "createdBy", "holder", "created", "updated", "started"]) {
      expect(byId(d, id)?.mono, id).toBeFalsy();
    }
  });
});

describe("detailFacts — what it refuses to do", () => {
  /**
   * claim.ts's rule, carried here: readings come from the server, the page never
   * derives one from its own clock. A grid that said "updated 3 minutes ago" would
   * keep counting in a backgrounded tab and be confidently wrong.
   */
  it("renders timestamps verbatim rather than as a client-computed 'ago'", () => {
    const fact = byId(detail(), "updated");
    expect(fact?.value).toBe(formatWhen("2026-09-01T22:44:31Z"));
    expect(fact?.value).toMatch(/2026, \d{1,2}:\d{2} [AP]M \S+$/);
    expect(fact?.value).not.toMatch(/ago/);
  });

  it("keeps the full instant available as a hover, since the row is truncated", () => {
    expect(byId(detail(), "created")?.title).toBe("2026-09-01T22:13:04Z");
  });

  /**
   * O1b (STA-125). Kind reads exactly like a fact — a short string in a table of short
   * strings — which is precisely why this pin exists. It is not one:
   * `store.assertConfiguredKind()` can refuse a value, and a `DetailFact` has nowhere to
   * put a refusal, so a row rendered from here would show the OLD kind after a rejected
   * write with no sentence saying why. It is an editor (`InlineKind`), mounted into the
   * SAME grid as a `FactRow` so its label stays in the label column.
   *
   * A read-only copy here would also be the second place one field is shown, which is
   * how the two start disagreeing during the 1.5s poll.
   */
  it("does not model kind as a fact — it is an editor, not a value", () => {
    expect(ids(detail())).not.toContain("kind");
    expect(byId(detail(), "kind")).toBeUndefined();
    // And not smuggled in under another name, either.
    expect(detailFacts(detail(), "workspace").map((fact) => fact.label)).not.toContain("Kind");
  });
});

describe("detailFacts — an idea", () => {
  const ideaRecord = (promoted: boolean) => ({ idea: { promoted } }) as unknown as IdeaDetailData;

  it("never prints an unpromoted idea's record id as its reference or internal id", () => {
    const d = detail({ issue: issue({ id: "idea-uuid", identifier: "idea-uuid" }), planRecord: ideaRecord(false) });
    const facts = detailFacts(d, "workspace");
    expect(facts.map((fact) => fact.id)).not.toContain("identifier");
    expect(facts.map((fact) => fact.id)).not.toContain("internalId");
    expect(facts.map((fact) => fact.value)).not.toContain("idea-uuid");
  });

  it("keeps both once the idea is promoted to tracker work", () => {
    const ids = detailFacts(detail({ planRecord: ideaRecord(true) }), "workspace").map((fact) => fact.id);
    expect(ids).toContain("identifier");
    expect(ids).toContain("internalId");
  });
});

describe("factsShapeOf — which facts line a record gets", () => {
  it("is a task's line for a leaf", () => {
    expect(factsShapeOf(detail())).toBe("task");
  });

  it("is an epic's line for the epic kind or anything with children", () => {
    expect(factsShapeOf(detail({ issue: issue({ kind: "epic" }) }))).toBe("epic");
    expect(factsShapeOf(detail({ children: [issue({ id: "child" })] as unknown as IssueDetail["children"] }))).toBe("epic");
  });

  it("is an idea's line for an unpromoted plan record, and work's once promoted", () => {
    expect(factsShapeOf(detail({ planRecord: { idea: { promoted: false } } as unknown as IdeaDetailData }))).toBe("idea");
    expect(factsShapeOf(detail({ issue: issue({ kind: "epic" }), planRecord: { idea: { promoted: true } } as unknown as IdeaDetailData }))).toBe("epic");
  });

  it("is a milestone's line on a milestone's own detail", () => {
    expect(factsShapeOf(detail({ milestonePlan: {} as IssueDetail["milestonePlan"] }))).toBe("milestone");
  });
});

describe("planTimeOf and planTimeWords — time against the plan", () => {
  const withTiming = (patch: Partial<IssueTiming>, plan: number | null = null) =>
    detail({ timing: { ...timing(), ...patch, subtreePlan: { ...timing().subtreePlan, estimatedSeconds: plan } } });

  it("is absent when there is neither a plan nor time spent, so the fact is not drawn", () => {
    expect(planTimeOf(detail())).toBeNull();
  });

  it("reads time spent of the plan, in the CLI's figures, and in words aloud", () => {
    const time = planTimeOf(withTiming({ activeSeconds: 9 * 3600 + 40 * 60, estimatedSeconds: 12 * 3600 }, 12 * 3600))!;
    expect(planTimeWords(time)).toEqual({ figure: "9h40m", rest: "of 12h", spoken: "9 hours 40 minutes of 12 hours" });
  });

  it("takes a parent's plan from its subtree when it has no estimate of its own", () => {
    expect(planTimeOf(withTiming({ activeSeconds: 3600 }, 4 * 3600))).toEqual({ spentSeconds: 3600, plannedSeconds: 4 * 3600 });
  });

  it("says which side is missing rather than inventing a zero", () => {
    expect(planTimeWords({ spentSeconds: null, plannedSeconds: 7200 })).toEqual({ figure: "2h", rest: "planned", spoken: "2 hours planned" });
    expect(planTimeWords({ spentSeconds: 1800, plannedSeconds: null })).toEqual({ figure: "30m", rest: "spent", spoken: "30 minutes spent, no plan" });
  });
});
