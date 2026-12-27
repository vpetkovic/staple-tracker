import { describe, expect, it } from "vitest";
import { inboxOrder } from "@/views/attention/attention-model";
import type { AttentionRow } from "./types";
import { canSnooze, rowsForWorkspace, rowWorkspaces, triageInbox } from "./inbox-triage";

function event(kind: string, patch: Partial<AttentionRow> = {}): AttentionRow {
  const { workspace = "app", ref = "APP-1" } = patch;
  return {
    workspace, ref, kind, key: `${workspace}/${kind}/${ref}`, title: "Ship", label: kind, detail: "Evidence",
    runId: null, conflictId: null, conflict: null, dismissible: false, ageSeconds: 120, since: "2026-12-20T00:00:00Z",
    action: { verb: "open", label: "Open", command: "" }, ...patch,
  };
}

function pair(n: number, files = ["test/run-hook.test.ts"], state: "warning" | "held" | "deferred" = "warning"): AttentionRow {
  const pairKey = `pair-${n}:${files.join(",")}`;
  return event("overlap", {
    key: `app/overlap/${pairKey}`, dismissible: true,
    meta: { pairKey, issueId: "focal", otherRepositoryId: "repo", otherIssueId: `i${n}`, otherIdentifier: `APP-${n}`, files, state },
  });
}

describe("triageInbox", () => {
  it("makes one list of due decisions, waiting work and updates across the registry", () => {
    const kinds = {
      needs: ["gate_pending", "gate_resubmitted", "person_blocked", "external_issue", "cloud_conflict", "follow_up_urgent",
        "in_review", "pr_merged", "run_stalled", "agreement_revoked", "behind_source", "stage_reached", "flow_proposal", "pr_checks_failing"],
      waiting: ["claim_silent"],
      updates: ["overlap", "unblocked", "run_stopped", "follow_up_stale"],
    };
    const facts = Object.values(kinds).flat().map((kind, i) => event(kind, { ref: `APP-${i}` }));
    const lists = triageInbox(facts);
    for (const lane of ["needs", "waiting", "updates"] as const) {
      expect(lists[lane].map(row => row.kind).sort()).toEqual(kinds[lane].sort());
      expect(lists[lane].every(row => row.cta && row.subgroup && row.lane === lane)).toBe(true);
    }
  });

  it("keeps two decisions a moment apart in one order, however their ages round", () => {
    const pair = (ages: [number, number]) => [
      event("gate_pending", { key: "box/gate_pending/b", since: "2026-12-10T10:00:00.200Z", ageSeconds: ages[0] }),
      event("gate_pending", { key: "box/gate_pending/a", since: "2026-12-10T10:00:00.900Z", ageSeconds: ages[1] }),
    ];
    for (const ages of [[60, 60], [61, 60]] as Array<[number, number]>) {
      expect(triageInbox(pair(ages)).needs.map(({ key }) => key.at(-1))).toEqual(["b", "a"]);
    }
  });

  it("orders two that came at the same time by what a person sees of them, not by the random ids in their keys", () => {
    const stopped = (id: string, ref: string | null, title: string) => event("run_stopped", { key: `box/run_stopped/${id}`, runId: id, ref, title });
    const listed = (...rows: AttentionRow[]) => [rows, [...rows].reverse()].map((read) => triageInbox(read).updates.map(({ ref, title }) => ref ?? title));
    for (const [first, second] of [["8c357da4", "27cc5ec2"], ["27cc5ec2", "8c357da4"]] as const) {
      expect(listed(stopped(first, "BOX-9", "Weekly cleanup"), stopped(second, "BOX-12", "Documentation pass"))).toEqual([["BOX-9", "BOX-12"], ["BOX-9", "BOX-12"]]);
      expect(listed(stopped(first, null, "Documentation pass"), stopped(second, null, "Weekly cleanup"))).toEqual([["Documentation pass", "Weekly cleanup"], ["Documentation pass", "Weekly cleanup"]]);
    }
  });

  it("tolerates sparse legacy records when counting across workspaces", () => {
    const legacy = { key: "app/gate_pending/1", workspace: "app" } as AttentionRow;
    const other = { ...legacy, key: "app/gate_pending/2", triage: { owner: "Mae", mine: false } };
    const result = triageInbox([legacy, other]);
    expect(result.needs[0]?.key).toBe(legacy.key);
    expect(result.waiting[0]?.detail).toContain("Mae");
    const second = { ...legacy, key: "app/gate_pending/3" };
    expect(triageInbox([second, legacy]).needs.map(({ key }) => key)).toEqual([legacy.key, second.key]);
  });

  it("keeps an unknown owner and a new kind visible, and an identified other owner in Waiting", () => {
    const mine = event("person_blocked", { triage: { hold: true, mine: true } });
    const other = event("gate_pending", { triage: { owner: "Mae", mine: false } });
    const open = event("approval_v2", { triage: { owner: "Sam" } });
    const result = triageInbox([other, mine, open]);
    expect(result.needs).toMatchObject([{ cta: "Resolve hold" }, { kind: open.kind }]);
    expect(result.waiting).toMatchObject([{ subgroup: "Other owners", detail: expect.stringContaining("Mae") }]);
  });

  it("groups by kind before priority and age, breaking ties by key, regardless of input order", () => {
    const approval = (ref: string, ageSeconds: number, priority: "high" | "medium") => event("gate_pending", { ref, ageSeconds, triage: { priority } });
    const rows = [event("cloud_conflict", { ageSeconds: 999 }), approval("X-2", 5, "high"), approval("X-1", 5, "high"),
      approval("X-4", 10, "medium"), approval("X-3", 7, "high")];
    expect(triageInbox(rows).needs.map(row => row.ref)).toEqual(["X-3", "X-1", "X-2", "X-4", "APP-1"]);
    expect(triageInbox(rows.reverse())).toEqual(triageInbox([...rows].reverse()));
  });

  it("honors an explicit placement for incoming reports", () => {
    const gate = event("gate_pending");
    const run = event("run_stalled");
    const check = event("pr_checks_failing", { ref: "APP-2", triage: { mine: true } });
    const merged = event("pr_merged", { ref: "APP-3" });
    const reports = (position: "first" | "checks" | "last") =>
      triageInbox([run, check, event("external_issue", { triage: { position } }), merged, gate]).needs.map(row => row.kind);
    expect(reports("first")[0]).toBe("external_issue");
    expect(reports("checks")).toEqual(["gate_pending", "pr_checks_failing", "external_issue", "pr_merged", "run_stalled"]);
    expect(reports("last").at(-1)).toBe("external_issue");
  });

  it("replaces duplicate review reminders, keeps independent decisions and routes drafts and pending checks to Waiting", () => {
    const { needs, waiting } = triageInbox([
      event("in_review"), event("pr_checks_failing", { triage: { owner: "Sam", mine: false, headSha: "123456789", fetchedAt: "2026-12-24T10:00:00Z" } }),
      event("in_review", { ref: "X-2" }), event("pr_merged", { ref: "X-2" }), event("gate_pending", { ref: "X-2" }),
      event("in_review", { ref: "X-3", triage: { draft: true } }), event("in_review", { ref: "X-4", triage: { pending: true } }),
      event("in_review", { workspace: "other" }),
    ]);
    expect(needs.map(row => row.kind)).toEqual(["gate_pending", "in_review", "pr_merged"]);
    expect(waiting.map(row => row.subgroup)).toEqual(["PR checks", "PR checks", "Draft reviews"]);
    const failure = waiting.find(row => row.kind === "pr_checks_failing");
    expect(failure?.detail).toContain("1234567");
    expect(failure?.detail).toContain("2026-12-24");
  });

  it("keeps an independent reviewable PR beside a failure on a sibling", () => {
    const ready = event("in_review", { triage: { reviewReady: true } });
    const failure = event("pr_checks_failing", { triage: { owner: "Sam", mine: false } });
    const triage = triageInbox([ready, failure]);
    expect(triage.needs.map(row => row.kind)).toEqual(["in_review"]);
    expect(triage.waiting.map(row => row.kind)).toEqual(["pr_checks_failing"]);
  });

  it("leaves an unassigned failure visible for triage", () => {
    const result = triageInbox([event("in_review"), event("pr_checks_failing", { triage: { revision: "ci" } })]);
    expect(result.needs).toMatchObject([{ kind: "pr_checks_failing", cta: "Triage failure" }]);
  });

  it("keeps the read key across unrelated branch commits without weakening decision versions", () => {
    const warning = pair(3);
    warning.meta!.version = "before";
    const first = triageInbox([warning]).updates[0]!;
    const changed = { ...warning, meta: { ...warning.meta!, version: "after" } };
    const next = triageInbox([changed]).updates[0]!;
    expect(next.key).toBe(first.key);
    expect(next.overlaps?.[0]?.meta?.version).toBe("after");
    expect(triageInbox([changed, pair(4)]).updates[0]?.key).not.toBe(first.key);
  });

  it("folds only a stopped run covered by the actual decision and preserves unrelated operational work", () => {
    const stopped = (stopReason: "gate_pending" | "vp_blocked" | "failure_streak", stopRefs: string[]) =>
      event("run_stopped", { ref: null, key: "app/run_stopped/" + stopReason, triage: { stopReason, stopRefs } });
    const result = triageInbox([event("gate_resubmitted"), stopped("gate_pending", ["APP-1"]), stopped("failure_streak", []),
      stopped("vp_blocked", ["APP-2"]), event("person_blocked", { workspace: "other", ref: "APP-2" })]);
    expect(result.needs.map(row => row.kind)).toEqual(["gate_resubmitted", "person_blocked", "run_stopped"]);
    expect(result.updates).toMatchObject([{ triage: { stopReason: "vp_blocked" } }]);
    expect(result.needs.at(-1)?.triage?.stopReason).toBe("failure_streak");
  });

  it("groups the seven inherited warnings in one update with every pair intact and no Dismiss", () => {
    const rows = Array.from({ length: 7 }, (_, i) => pair(i + 2));
    for (const row of rows) row.meta!.inherited = true;
    const { needs, waiting, updates } = triageInbox(rows);
    expect(needs).toEqual([]);
    expect(waiting).toEqual([]);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ subgroup: "Overlap", cta: "View evidence", dismissible: false });
    expect(updates[0]?.overlaps).toHaveLength(7);
    expect(updates[0]?.title).toContain("7");
    expect(updates[0]?.detail).toContain("test/run-hook.test.ts");
    expect(triageInbox(rows.slice(1)).updates[0]?.key).toBe(updates[0]?.key);
    expect(triageInbox([...rows, pair(9)]).updates[0]?.key).not.toBe(updates[0]?.key);
    expect(rows.every(row => row.dismissible)).toBe(true);
  });

  it("keeps the same case through seven to eight matches whichever ticket checked out first", () => {
    const replay = (older: boolean, extended: boolean) => {
      const files = extended ? ["design/runs.md", "src/core/run-hook.ts"] : [];
      const peers = extended ? [880, 881, 882, 883, 884, 887, 889, 890] : [881, 882, 883, 884, 887, 889, 890];
      return peers.map(n => {
        const row = pair(n, n === 880 ? files : [...files, "test/run-hook.test.ts"]);
        const m = row.meta!;
        const peer = n === 881 ? "web" : "app";
        m.issueWorkspace = older ? peer : "app";
        m.otherWorkspace = older ? "app" : peer;
        m.inherited = !extended;
        if (older) {
          [m.issueId, m.otherIssueId] = [m.otherIssueId, m.issueId];
          [row.ref, m.otherIdentifier] = [m.otherIdentifier, row.ref!];
        }
        return row;
      });
    };
    for (const extended of [false, true]) {
      const forward = triageInbox(replay(false, extended));
      const reversed = replay(true, extended);
      const { needs, updates } = triageInbox(reversed);
      expect(needs).toEqual([]);
      expect(updates).toHaveLength(extended ? 2 : 1);
      const shared = updates.find(row => row.overlaps?.length === 7);
      const expected = forward.updates.find(row => row.overlaps?.length === 7);
      expect(shared).toMatchObject({ ref: "APP-1", workspace: "app", key: expected?.key, title: expected?.title });
      expect(triageInbox(rowsForWorkspace(reversed, "web")).updates).toEqual([shared]);
    }
  });

  it("does not sweep other work, unrelated paths, individual holds or release requests into an update", () => {
    const elsewhere = pair(9);
    elsewhere.meta!.issueWorkspace = "web";
    elsewhere.meta!.otherWorkspace = "app";
    const rows = [pair(2, ["a", "b"]), pair(3, ["b", "a"]), pair(4, ["b", "c"]), pair(5, undefined, "held"),
      pair(6, undefined, "held"), pair(7, undefined, "deferred"), pair(8), elsewhere];
    const result = triageInbox(rows);
    expect(result.needs).toMatchObject([{ cta: "Review overlap", dismissible: false }, { cta: "Review overlap", dismissible: false }]);
    expect(result.waiting).toMatchObject([{ subgroup: "Deferred decisions" }]);
    expect(result.updates.map(row => row.overlaps?.length).sort()).toEqual([1, 1, 1, 2]);
    expect(triageInbox([...rows].reverse())).toEqual(result);
    expect(rowsForWorkspace(result.updates, "web")).toHaveLength(1);
    expect(rowWorkspaces(elsewhere).sort()).toEqual(["app", "web"]);
  });

  it("opens a deferred ticket from the right workspace when merged under its peer", () => {
    const merged = event("overlap", { ref: "WEB-3", meta: {
      pairKey: "apiweb", issueId: "a", issueWorkspace: "web", otherWorkspace: "app", otherRepositoryId: "repo",
      otherIssueId: "b", otherIdentifier: "APP-1", files: ["a"], state: "deferred" } });
    const grouped = triageInbox([merged]).waiting;
    expect(grouped[0]?.rawKey).toBe(merged.key);
    expect(inboxOrder(grouped)).toEqual([{ workspace: "web", ref: "WEB-3" }]);
  });

  it("keeps all evidence together when a case has peers in two different workspaces", () => {
    const b = pair(2), c = pair(3);
    b.meta!.otherWorkspace = "web";
    c.meta!.otherWorkspace = "api";
    const all = [b, c, pair(4, ["other.ts"])];
    const group = triageInbox(all).updates.find(row => row.overlaps?.length === 2)!;
    expect(rowWorkspaces(group).sort()).toEqual(["api", "app", "web"]);
    expect(triageInbox(rowsForWorkspace(all, "web")).updates).toEqual([group]);
    expect(rowsForWorkspace([group], "api")).toEqual([group]);
    expect(rowsForWorkspace(all, "elsewhere")).toHaveLength(0);
  });

  it("keeps scoped case keys stable when the same path links two distinct sets of peers", () => {
    const rows = ["BA", "BC", "BD", "ED"].map((edge, i) => {
      const row = pair(i);
      row.workspace = row.ref = row.meta!.issueId = row.meta!.issueWorkspace = edge[0]!;
      row.meta!.otherIdentifier = row.meta!.otherIssueId = row.meta!.otherWorkspace = edge[1]!;
      return row;
    });
    const cases = triageInbox(rows).updates;
    expect(cases).toHaveLength(2);
    for (const ws of "ABCDE") {
      const local = triageInbox(rowsForWorkspace(rows, ws)).updates;
      expect(local.map(row => row.key)).toEqual(rowsForWorkspace(cases, ws).map(row => row.key));
    }
  });

  it("escalates only actual holds and PR failures owned by this person", () => {
    const fail = event("pr_checks_failing", { triage: { mine: true } });
    const warn = pair(7);
    warn.meta!.policy = "hold";
    const { needs, updates } = triageInbox([fail, warn]);
    expect(needs).toMatchObject([{ cta: "Inspect failure" }]);
    expect(updates).toMatchObject([{ cta: "View evidence" }]);
  });

  it("keeps one source case reachable in every affected workspace and opens its local child first", () => {
    const source = event("behind_source", { children: ["app", "web"].map(workspace =>
      ({ workspace, identifier: workspace + "-1", issueId: workspace } as NonNullable<AttentionRow["children"]>[number])) });
    expect(rowsForWorkspace([source], "web")[0]?.children?.[0]?.workspace).toBe("web");
    expect(rowsForWorkspace([source], "api")).toEqual([]);
    expect(rowsForWorkspace([source], "")[0]?.children?.[0]?.workspace).toBe("app");
    expect(rowWorkspaces(source).sort()).toEqual(["app", "web"]);
    const subjectKey = (ws: string) => triageInbox(rowsForWorkspace([source], ws)).needs[0]?.key;
    expect(subjectKey("web")).toBe(subjectKey("app"));
  });

  it("snoozes one episode, and surfaces an owner change or resubmission even without an intervening read", () => {
    const gate = event("gate_pending", { triage: { owner: "Sam", revision: "1" } });
    const key = triageInbox([gate]).needs[0]!.key;
    const snoozes = new Map([[key, 12345]]);
    const same = triageInbox([{ ...gate, detail: "Waiting 1d", ageSeconds: 123456 }], snoozes);
    expect(same.needs).toHaveLength(0);
    expect(same.waiting).toMatchObject([{ subgroup: "Snoozed", snoozedUntil: 12345, rawKey: gate.key }]);
    for (const triage of [{ owner: "Ali", revision: "1" }, { owner: "Sam", revision: "2" }]) {
      expect(triageInbox([{ ...gate, triage }], snoozes).needs).toHaveLength(1);
    }
    expect(triageInbox([gate]).needs[0]?.key).toBe(key);
  });

  it("never demotes a critical decision, incident or real hold via snooze", () => {
    const rows = [event("cloud_conflict"), event("person_blocked"), event("follow_up_urgent"), pair(9, undefined, "held"),
      event("in_review", { triage: { priority: "critical" } })];
    expect(rows.every(row => !canSnooze(row))).toBe(true);
    expect(triageInbox(rows, new Map(rows.map(row => [row.key, 12345]))).needs).toHaveLength(rows.length);
  });

  it("keys failures by head, retaining the server key and ignoring refresh time", () => {
    const check = (headSha: string, fetchedAt: string) =>
      triageInbox([event("pr_checks_failing", { triage: { headSha, fetchedAt } })]).needs[0]!;
    expect(check("ab", "later").key).toBe(check("ab", "earlier").key);
    expect(check("ac", "later").key).not.toBe(check("ab", "later").key);
    expect(check("ab", "later").rawKey).toBe("app/pr_checks_failing/APP-1");
  });
});
