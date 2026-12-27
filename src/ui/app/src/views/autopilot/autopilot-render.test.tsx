/**
 * The Autopilot page rendered to markup, as the rest of the app's view tests are (no DOM):
 * which pane is drawn at which width, what the list and a run say, and the states.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { RunEntry } from "@/lib/types";
import { AutopilotLayout, type AutopilotPageProps } from "./AutopilotPage";
import { AutopilotNotice } from "@/components/autopilot/AutopilotBadge";
import { buildRunsState, RunsContext } from "@/lib/runs";
import { initiativeHistory } from "./Initiative";
import { entry, failedEntry, issue, NOW, run, take, workingEntry } from "./fixtures";

const never = (name: string) => () => {
  throw new Error(`${name} was called during render`);
};

function render(over: Partial<AutopilotPageProps> & { wide?: boolean | null } = {}): string {
  const { wide = true, ...props } = over;
  return renderToStaticMarkup(
    <AutopilotLayout
      entries={[]}
      selectedRunId={null}
      onSelectRun={never("onSelectRun")}
      hrefFor={(target) => `/?view=autopilot&run=${target}`}
      onOpenTicket={never("onOpenTicket")}
      showWorkspace={false}
      loading={false}
      error={null}
      now={NOW}
      wide={wide}
      {...props}
    />,
  );
}

/** The markup of one element and everything in it, found by an attribute. */
function part(html: string, attribute: string): string {
  const at = html.indexOf(attribute);
  expect(at, attribute).toBeGreaterThan(-1);
  const open = html.lastIndexOf("<", at);
  const tag = /^<(\w+)/.exec(html.slice(open))![1]!;
  let depth = 0;
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, "g");
  re.lastIndex = open;
  for (let match = re.exec(html); match; match = re.exec(html)) {
    depth += match[1] ? -1 : 1;
    if (depth === 0) return html.slice(open, re.lastIndex);
  }
  return html.slice(open);
}

const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"');

describe("the run list", () => {
  const scope = { kind: "issue", issueId: "epic", identifier: "APP-2" } as const;
  const first = workingEntry({ title: "Publish reports", run: { ...workingEntry().run, scope, actor: "builder" } });
  const second = entry({ title: first.title, run: run({ id: "second", scope, actor: "writer", state: "paused" }) });

  it("shows one live epic with both worker states and targets the selected worker on desktop and phone", () => {
    const entries = [first, second];
    for (const wide of [true, false]) {
      const list = part(render({ entries, wide }), "data-run-list");
      expect(text(list).match(/Publish reports/g)).toHaveLength(1);
      expect(text(list)).toContain("2 workers");
      expect(text(part(list, `data-run-item="${first.run.id}"`))).toMatch(/builder.*Working on EXE-366/);
      expect(text(part(list, 'data-run-item="second"'))).toMatch(/writer.*Paused/);
      const selected = render({ entries, wide, selectedRunId: "second" });
      expect(selected).toContain('data-run-stop="second"');
      expect(selected).not.toContain(`data-run-stop="${first.run.id}"`);
      if (wide) expect(part(selected, 'data-run-item="second"')).toContain('aria-current="true"');
    }
  });

  it("orders outcomes by when they happened and marks a retry under a replacement actor", () => {
    const attempt = (at: string, end: string, issueId: string) =>
      take(1, { issueId, identifier: issueId, takenAt: at, recordedAt: end, outcome: "failed" });
    const previous = entry({ run: run({ id: "previous", actor: "a", scope, tickets: [attempt("09:00", "11:00", "A")] }) });
    const other = entry({ run: run({ id: "other", actor: "b", scope, tickets: [attempt("10:00", "10:10", "B")] }) });
    const retry = entry({ run: run({ id: "retry", actor: "c", scope, tickets: [attempt("11:01", "11:02", "A")] }) });
    const events = initiativeHistory([retry, other, previous]).filter((event) => event.ticket);
    expect(events.map(({ at, label }) => [at, label])).toEqual([
      ["11:02", "A · Failed · Retry"], ["11:00", "A · Failed"], ["10:10", "B · Failed"],
    ]);
  });

  it("reports shared progress once and offers both actions when only one worker is paused", () => {
    const scopeProgress = { total: 8, done: 4, active: 2, review: 1 };
    const list = text(part(render({ entries: [first, second].map((e) => ({ ...e, scopeProgress })) }), "data-run-list"));
    expect(list.match(/4 of 8 done · 2 active · 1 in review/g)).toHaveLength(1);
    for (const label of ["Pause all", "Resume all", "Stop all", "History"]) expect(list).toContain(label);
  });

  it("groups previous workers with their initiative but keeps other scopes, workspaces and queues separate", () => {
    const separate = [
      entry({ title: first.title, run: run({ id: "other", scope: { ...scope, issueId: "other" } }) }),
      { ...second, workspace: "elsewhere", run: { ...second.run, id: "elsewhere" } },
      ...["q1", "q2"].map((id) => entry({ title: first.title, run: run({ id }) })),
      ...["h1", "h2"].map((id) => entry({ title: first.title, run: run({ id, scope, state: "completed" }) })),
    ];
    const list = text(part(render({ entries: [first, second, ...separate], wide: false }), "data-run-list"));
    expect(list.match(/Publish reports/g)).toHaveLength(5);
    expect(list).toContain("Running now5");
    expect(list).not.toContain("Earlier");
    expect(list).toContain("2 workers");
  });

  it("links both workers from the epic notice and drops the ended worker on refresh", () => {
    const notice = (entries: RunEntry[]) => renderToStaticMarkup(
      <RunsContext value={buildRunsState(entries)}>
        <AutopilotNotice workspace={first.workspace} issueId={scope.issueId} />
      </RunsContext>,
    );
    const both = notice([first, second]);
    expect(both.match(/<button/g)).toHaveLength(2);
    expect(text(both)).toMatch(/builder.*writer/);
    expect(notice([first, { ...second, run: { ...second.run, state: "stopped" } }])).not.toContain("writer");
  });

  it("names each run by its title, with its scope and who ran it", () => {
    const epic = workingEntry({
      title: "The person stays in the loop",
      run: { ...workingEntry().run, actor: "claude-epic-runner", scope: { kind: "issue", issueId: "i-369", identifier: "STA-369" } },
    });
    const item = text(part(render({ entries: [epic] }), `data-run-item="${epic.run.id}"`));
    expect(item).toContain("The person stays in the loop");
    expect(item).toContain("Epic STA-369 · claude-epic-runner");
  });

  it("a working run's pill names the ticket it holds, and its tally counts what it did", () => {
    const working = workingEntry();
    const item = text(part(render({ entries: [working] }), `data-run-item="${working.run.id}"`));
    expect(item).toContain("Working on EXE-366");
    expect(item).toContain("2 done");
    expect(item).toContain("1 failed");
  });

  it("groups live runs under Running now and ended ones under Earlier, with the workspace on All workspaces", () => {
    const html = render({ entries: [failedEntry(), workingEntry()], showWorkspace: true });
    const list = text(part(html, "data-run-list"));
    expect(list.indexOf("Running now")).toBeLessThan(list.indexOf("Earlier"));
    expect(list).toContain("ai-inbox-supabase");
  });
});

describe("which pane is drawn", () => {
  const live = workingEntry();
  const ended = failedEntry();

  it("a wide page with nothing selected shows the newest live run, and selects nothing", () => {
    const html = render({ entries: [ended, live], wide: true });
    expect(html).toContain("data-run-list");
    expect(html).toContain(`data-run-detail="${live.run.id}"`);
    expect(part(html, `data-run-item="${live.run.id}"`)).toContain('aria-current="true"');
  });

  it("a narrow page with nothing selected is the list alone", () => {
    const html = render({ entries: [ended, live], wide: false });
    expect(html).toContain("data-run-list");
    expect(html).not.toContain("data-run-detail");
  });

  it("a narrow page with a run selected is that run alone, with a way back", () => {
    const html = render({ entries: [ended, live], wide: false, selectedRunId: ended.run.id });
    expect(html).not.toContain("data-run-list");
    expect(html).toContain(`data-run-detail="${ended.run.id}"`);
    expect(html).toContain("data-run-back");
  });

  it("a run that cannot be found says so and offers every run", () => {
    const html = render({ entries: [live], selectedRunId: "0000000000-gone" });
    expect(html).toContain("data-run-unknown");
    expect(text(html)).toContain("This run could not be found");
    expect(text(html)).toContain("Show all runs");
  });

  it("a linked run still being read is a loading pane, not a run that cannot be found", () => {
    const html = render({ entries: [live], selectedRunId: "0000000000-old", selectedLoading: true });
    expect(html).toContain('data-run-loading="run"');
    expect(html).not.toContain("data-run-unknown");
  });
});

describe("the Now panel", () => {
  const now = (e: RunEntry) => part(render({ entries: [e], selectedRunId: e.run.id }), "data-run-now");

  it("leads with the ticket being worked and when it was taken", () => {
    const panel = now(workingEntry());
    expect(panel).toContain('data-ticket-chip="EXE-366"');
    expect(panel).toContain('data-variant="lead"');
    expect(text(panel)).toMatch(/Working on.*taken \d\d:\d\d · 5m so far/);
  });

  it("names an attached driver", () => {
    const panel = now(workingEntry());
    expect(panel).toContain('data-run-driver="true"');
    expect(text(panel)).toContain("Driver attached (claude)");
  });

  it("warns when no driver is attached", () => {
    const panel = now(workingEntry({ driver: null }));
    expect(panel).toContain('data-run-driver="none"');
    expect(text(panel)).toContain("No driver attached: the next ticket waits until an agent continues this run.");
  });

  it("warns, in the risk colour, when the driver stopped responding", () => {
    const silent = workingEntry();
    silent.driver = { ...silent.driver!, alive: false };
    const panel = now(silent);
    expect(panel).toContain('data-run-driver="false"');
    expect(panel).toContain("var(--plain-risk-fg)");
    expect(text(panel)).toContain("The driver stopped responding: the run takes nothing until a driver attaches or you stop it.");
  });

  it("a paused run says it takes nothing until resumed", () => {
    const paused = workingEntry({ run: { ...workingEntry().run, state: "paused" } });
    expect(text(now(paused))).toContain("It takes nothing until you resume it.");
  });

  it("an ended run says how it ended and offers the one thing to do about it", () => {
    const panel = now(failedEntry());
    expect(text(panel)).toContain("AII-37 failed twice in a row");
    expect(panel).toContain('data-ticket-chip="AII-37"');
    expect(panel).toContain('data-run-stop-reason="failure_streak"');
    expect(text(part(panel, "data-run-attention"))).toBe("Open AII-37");
  });

  it("a goal met offers to review the milestone", () => {
    const goalMet = failedEntry({
      run: run({
        state: "completed",
        scope: { kind: "milestone", issueId: "m-553", identifier: "STA-553" },
        stop: { reason: "goal_met", detail: { milestone: "STA-553" }, by: null, note: null, at: "2026-11-26T01:00:00.000Z" },
        endedAt: "2026-11-26T01:00:00.000Z",
      }),
    });
    expect(text(part(now(goalMet), "data-run-attention"))).toBe("Review STA-553");
  });
});

describe("stat tiles", () => {
  const tiles = (e: RunEntry) => [...render({ entries: [e], selectedRunId: e.run.id }).matchAll(/data-run-stat="(\w+)"/g)].map((m) => m[1]);

  it("draws a tile per limit set, and Left in scope only while the run is live", () => {
    expect(tiles(workingEntry())).toEqual(["done", "left", "tickets", "took"]);
    expect(tiles(failedEntry())).toEqual(["done", "tickets", "took"]);
    expect(tiles(failedEntry({ facts: workingEntry().facts }))).toEqual(["done", "tickets", "took"]);
    const all = workingEntry({ run: run({ budget: { maxTickets: 5, until: "2026-11-26T14:00:00.000Z", ceilingPercent: 80, ceilingAccount: null } }) });
    expect(tiles(all)).toEqual(["done", "left", "tickets", "time", "usage", "took"]);
    expect(tiles(entry())).toEqual(["done", "left", "limit", "took"]);
  });
});

describe("the tickets", () => {
  const tickets = (e: RunEntry) => part(render({ entries: [e], selectedRunId: e.run.id }), 'aria-label="Tickets"');

  it("tags a second take of the same ticket as a retry", () => {
    const html = tickets(workingEntry());
    const rows = html.split("data-run-ticket=").slice(1);
    expect(rows.map((row) => row.includes("data-run-retry"))).toEqual([false, false, true, false]);
  });

  it("prints a failed take's reason as a sentence under it, and its outcome as a word", () => {
    const html = tickets(failedEntry());
    const failures = [...html.matchAll(/data-run-failure=""[^>]*>(.*?)<\/p>/g)].map((m) => text(m[1]!));
    expect(failures).toEqual(["The agent session ran out of time.", "It finished without a review."]);
    expect(text(html)).toContain("Failed");
  });

  it("a deleted ticket falls back to the identifier the take recorded", () => {
    const gone = failedEntry({ issues: [] });
    const html = tickets(gone);
    expect(html).toContain('data-ticket-chip="AII-37" data-deleted=""');
    expect(text(html)).toContain("deleted");
  });

  it("a run that took nothing says so", () => {
    expect(text(tickets(entry()))).toContain("It has taken no tickets yet.");
  });

  it("lists changed instruction documents under the tickets", () => {
    const change = { seq: 1, ref: "STA-1", issueId: "i", key: "rules", revision: 2, instructions: true, actor: null, at: NOW.toISOString() };
    const html = render({ entries: [workingEntry({ instructionsChanged: [change] })] });
    expect(text(part(html, "data-run-instructions"))).toBe("1 instruction document changed since its last take: rules");
  });
});

describe("up next", () => {
  it("lists the first five ready tickets in pickup order, then how many more and how many wait", () => {
    const rows = Array.from({ length: 7 }, (_, i) => ({ issueId: `n-${i}`, identifier: `EXE-${i + 10}`, held: false }));
    const live = workingEntry();
    live.facts = { ...live.facts!, workable: [{ issueId: "i-366", identifier: "EXE-366", held: true }, ...rows] };
    live.issues = [...live.issues, ...rows.map((row) => issue({ issueId: row.issueId, identifier: row.identifier }))];
    const html = part(render({ entries: [live] }), "data-run-next");
    expect([...html.matchAll(/data-ticket-chip="([^"]+)"/g)].map((m) => m[1])).toEqual(["EXE-10", "EXE-11", "EXE-12", "EXE-13", "EXE-14"]);
    expect(text(html)).toContain("2 more ready");
    expect(text(html)).toContain("1 waiting on work others hold");
  });

  it("is not drawn for an ended run, even one that still carries facts", () => {
    expect(render({ entries: [failedEntry({ facts: workingEntry().facts })] })).not.toContain("data-run-next");
  });
});

describe("goal", () => {
  it("counts the criteria met and names whose approval closes it", () => {
    const goal = workingEntry({
      run: run({ scope: { kind: "milestone", issueId: "m-1", identifier: "STA-533" }, goal: { gateOwner: "VP", childCap: 3, children: [], gatedAt: null } }),
      goal: {
        milestone: { identifier: "STA-533", title: "Quick wins", status: "in_progress" },
        criteria: [
          { position: 1, text: "Each member is in review", verdict: "met", marked: "met", evidence: [], note: null, markedBy: null, markedAt: null, runId: null, why: null },
          { position: 2, text: "Each PR is merged", verdict: "unmet", marked: null, evidence: [], note: null, markedBy: null, markedAt: null, runId: null, why: null },
        ],
        counts: { met: 1, unmet: 1, unknown: 0, total: 2 },
        met: false,
        pace: { verdict: "no_target" } as never,
        children: { cap: 3, created: 0, left: 3, refs: [] },
        gate: null,
      },
    });
    const html = part(render({ entries: [goal] }), "data-run-goal");
    expect(text(html)).toContain("1 of 2 criteria met · approved by VP");
    expect(html.match(/data-goal-criterion=/g)).toHaveLength(2);
  });
});

describe("states", () => {
  it("no runs: says what a run is and how one starts", () => {
    const html = render({ entries: [] });
    expect(html).toContain("data-run-history-empty");
    expect(text(html)).toContain("No autopilot runs yet");
    expect(text(html)).toContain("staple run drive --scope queue --agent claude --max-tickets 5");
  });

  it("loading: a skeleton, announced as busy", () => {
    const html = render({ entries: [], loading: true });
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain("data-run-history-empty");
  });

  it("a linked run being read on an empty list is loading, not \"no runs\"", () => {
    const html = render({ entries: [], selectedRunId: "0123456789abcdef", selectedLoading: true });
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain("data-run-history-empty");
  });

  it("a linked run that was not found on an empty list says so, not \"no runs\"", () => {
    const html = render({ entries: [], selectedRunId: "0123456789abcdef", selectedLoading: false });
    expect(html).toContain("data-run-unknown");
    expect(html).not.toContain("data-run-history-empty");
  });

  it("an error is said, not hidden behind an empty page", () => {
    const html = render({ entries: [workingEntry()], error: new Error("The runs could not be read") });
    expect(text(html)).toContain("The runs could not be read");
    expect(html).not.toContain("data-run-list");
  });
});


it("shows the current worker session, checkpoint and usage scope on wide and narrow runs", () => {
  const current = workingEntry({ agentSession: {
    provider: "Codex CLI", model: "demo-model", code: "abcd1234", state: "connected", assist: null,
    checkpoint: "missing", reminders: true, ref: "EXE-366", seen: null,
    usage: { tokens: 1500, inputTokens: 1000, outputTokens: 500, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, shared: false, costs: [], cost: null, sessionCost: null, observedAt: "2026-12-01T10:00:00Z" },
  } });
  for (const wide of [true, false]) {
    const html = render({ entries: [current], wide, selectedRunId: current.run.id });
    const session = text(part(html, "data-agent-session"));
    expect(session).toContain("Codex CLI");
    expect(session).toContain("demo-model");
    expect(session).toContain("…abcd1234");
    expect(session).toContain("staple checkpoint --help");
    expect(session).toContain("This attempt");
  }
});

describe("a run's follow-ups", () => {
  const scope = { kind: "issue", issueId: "epic", identifier: "APP-50" } as const;
  const parked = (identifier: string, why: string) => ({ issueId: `id-${identifier}`, identifier, why, eligible: true, held: false, foundIn: "APP-52", priority: "medium", proximity: "active_commitment", createdAt: NOW.toISOString() });

  it("says the policy, what it took of its limit and what it left, live from the facts, with links", () => {
    const live = workingEntry({
      run: { ...workingEntry().run, scope, followUps: { policy: "drain_high", cap: 3, drained: ["id-APP-91"] } },
      facts: { ...workingEntry().facts!, followUps: { policy: "drain_high", cap: 3, drained: ["id-APP-91"], parked: [parked("APP-88", "policy")] } } as RunEntry["facts"],
      issues: [issue({ issueId: "id-APP-88", identifier: "APP-88" })],
    });
    const line = part(render({ entries: [live], selectedRunId: live.run.id }), "data-run-follow-ups");
    expect(text(line).replace("Status: Todo", "")).toBe("Follow-ups·Takes urgent follow-ups · 1 of 3 taken · left: APP-88 (not urgent)");
    expect(line).toMatch(/<button[^>]*>[\s\S]*APP-88/);
    expect(line).not.toContain("data-run-follow-ups-invalid");
  });

  it("reads what an ended run left from its stop by immutable issueId, and warns without claiming a policy when settings are invalid", () => {
    const renumbered = entry({
      run: run({
        scope,
        state: "completed",
        followUps: { policy: "park", cap: 3, drained: [] },
        stop: { reason: "scope_empty", detail: { followUps: { policy: "park", cap: 3, drained: [], parked: [parked("APP-91", "policy"), parked("APP-88", "policy")] } }, by: null, note: null, at: NOW.toISOString() },
        endedAt: NOW.toISOString(),
      }),
      // APP-91 was renumbered to APP-999 while an unrelated issue now holds APP-91.
      issues: [
        issue({ issueId: "id-APP-91", identifier: "APP-999", title: "Real parked finding" }),
        issue({ issueId: "id-other", identifier: "APP-91", title: "Unrelated ticket" }),
      ],
    });
    const html = render({ entries: [renumbered], selectedRunId: renumbered.run.id });
    const fact = text(part(html, "data-run-follow-ups"));
    expect(fact).toContain("APP-999");
    expect(fact).not.toContain("APP-91");
    expect(text(part(html, "data-run-now"))).toContain("Finished: nothing left to do · 2 follow-ups left for you");

    const invalid = entry({
      run: run({
        scope,
        state: "completed",
        followUps: { policy: "drain_all", cap: 3, drained: [], invalid: true },
        stop: { reason: "scope_empty", detail: {}, by: null, note: null, at: NOW.toISOString() },
        endedAt: NOW.toISOString(),
      }),
    });
    const invalidHtml = render({ entries: [invalid], selectedRunId: invalid.run.id });
    expect(text(part(invalidHtml, "data-run-follow-ups"))).not.toContain("Takes all follow-ups");
    expect(part(invalidHtml, "data-run-follow-ups-invalid")).toContain("Follow-up settings could not be read, so this run refuses to continue until they are repaired.");
  });

  it("has no follow-up line for the whole queue or the follow-ups scope, which names itself", () => {
    expect(render({ entries: [workingEntry()], selectedRunId: workingEntry().run.id })).not.toContain("data-run-follow-ups");
    const virtual = entry({ title: undefined, run: run({ scope: { kind: "follow_ups" } }) });
    const html = render({ entries: [virtual], selectedRunId: virtual.run.id });
    expect(html).not.toContain("data-run-follow-ups");
    expect(text(part(html, "data-run-meta"))).toContain("Follow-ups");
    expect(text(part(html, "data-run-title"))).toBe("Follow-ups");
  });
});
