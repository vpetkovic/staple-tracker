/**
 * C2 — the working protocol `staple init` teaches.
 *
 * `AGENTS.md` beside the workspace database (`.staple/AGENTS.md` since A5, and
 * `.tasks/AGENTS.md` before it) is the only onboarding surface a cold harness is
 * guaranteed to find, so what is pinned here is (a) that every rule the epic
 * depends on is actually IN the text — a guide that quietly loses the identity
 * rule or the "never automatic" rule is worse than no guide — and (b) that init
 * writes it exactly once and never again over an operator's edits.
 *
 * All three surfaces are covered: core initWorkspace(), the CLI, and the MCP
 * `init` tool, because the ticket's promise is that they behave the same.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IDEA_ROUTING, renderAgentsGuide, writeAgentsGuide } from "../src/core/agents-template.js";
import { initWorkspace, stapleHome } from "../src/core/workspace.js";
import { CLI_ENTRY, TSX_CLI, cleanEnv, startMcpClient, toolPayload } from "./fixtures/contract-support.js";
import { cliNodeArgs } from "./fixtures/test-bundles.js";

let home: string;
const PLANS_HEADING = "### Plans and specs are staple records";
const FINDINGS_HEADING = "## Findings and rulings on open work";
const ROUTING_HEADING = "### Idea or ticket";
const MISTAKE_HEADING = "## Correcting a mistake";
const tempRoots: string[] = [];

function scratch(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `staple-guide-${label}-`));
  tempRoots.push(dir);
  return dir;
}

/** The CLI in a chosen cwd — repo-local init has no --dir, it uses process.cwd(). */
function cliIn(cwd: string, ...args: string[]): { status: number; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, cliNodeArgs(args), {
    cwd,
    env: cleanEnv({ STAPLE_HOME: home }),
    encoding: "utf8",
  });
  return { status: result.status ?? 0, stdout: result.stdout, stderr: result.stderr };
}

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "staple-guide-home-"));
  tempRoots.push(home);
  process.env.STAPLE_HOME = home;
});

afterAll(() => {
  for (const dir of tempRoots) rmSync(dir, { recursive: true, force: true });
  delete process.env.STAPLE_HOME;
});

// ------------------------------------------------------------- the content

describe("the guide teaches the whole protocol", () => {
  const guide = renderAgentsGuide({ slug: "demo", prefix: "DEM" });

  it("names this workspace, so a cold reader knows which identifiers are theirs", () => {
    expect(guide).toContain("`demo`");
    expect(guide).toContain("DEM-1");
    // Examples use the workspace's own prefix rather than a foreign one.
    expect(guide).toContain("staple checkout DEM-42");
  });

  it("teaches ONE form for an estimate-only change: the explicit verb, never a restated status", () => {
    expect(guide).toContain("staple estimate DEM-42 2h");
    expect(guide).toContain("--clear");
    expect(guide).toContain("`set_estimate`");
    expect(guide).not.toMatch(/staple status DEM-42 \S+\s+--estimate/);
    expect(guide).not.toContain("--no-estimate");
  });

  it("teaches the loop, including that a conflict means pick another task", () => {
    for (const step of ["staple inbox", "staple checkout", "plan", "staple comment", "staple done", "staple events"]) {
      expect(guide, step).toContain(step);
    }
    expect(guide).toMatch(/conflict means pick a different task/i);
    expect(guide).toMatch(/never retry the same one/i);
    expect(guide).toMatch(/blockers_resolved/);
  });

  /**
   * STA-170. The queue is the first rule in the guide that can REFUSE a
   * checkout for a reason that is not about the issue itself, so the three
   * things pinned here are the three an agent gets wrong: that READY is an
   * enforced order rather than a suggestion, that a queued epic stands for its
   * leaf work instead of being claimable, and that all three refusal codes mean
   * "stop and take what I named" rather than "try again".
   */
  it("teaches that READY is the effective queue, and how the plan expands", () => {
    expect(guide).toMatch(/READY is the order, not a suggestion/i);
    expect(guide).toMatch(/READY is not a\s+suggestion/i);
    // The two orders, by name, and the rule that separates them.
    expect(guide).toMatch(/plan order/i);
    expect(guide).toMatch(/effective order/i);
    expect(guide).toMatch(/container expanded to its leaf work/i);
    expect(guide).toMatch(/never a checkout target/i);
    expect(guide).toMatch(/prefix, not a filter/i);
    expect(guide).toContain("planPosition");
    // The commands that print each one, and the one to run before claiming.
    expect(guide).toContain("staple queue --effective");
    expect(guide).toContain("staple queue next");
    expect(guide).toMatch(/before you claim anything/i);
    // Order is a human's statement, so it is not derived from the usual proxies.
    expect(guide).toMatch(/not derived from priority/i);
  });

  it("teaches that Labs experiments are read, never switched, and that feature_off goes to the person", () => {
    // Where an agent reads them, on both surfaces.
    for (const read of ["`show_about`", "`labs.<id>`", "staple labs --json"]) expect(guide, read).toContain(read);
    // The three ways an agent could switch one, each named as not theirs.
    expect(guide).toMatch(/only a\s+person turns one on or off/i);
    expect(guide).toMatch(/never toggle one/i);
    expect(guide).toMatch(/do not pass\s+.--person/i);
    expect(guide).toMatch(/never set .STAPLE_LABS/i);
    // The refusal: its code and exit status, not retried, and the enable path relayed for this workspace.
    expect(guide).toContain("`feature_off` (exit 22)");
    expect(guide).toMatch(/do not retry it/i);
    expect(guide).toContain("detail.enable");
    expect(guide).toContain("staple labs on exampleFlag --ws demo --person");
  });

  it("teaches that conflict, gated and out_of_order all mean stop, never retry", () => {
    // Each code with its exit status, so an agent reading a shell result knows
    // which of the three it hit without parsing prose.
    for (const pin of ["`conflict`", "`gated`", "`out_of_order`"]) {
      expect(guide, pin).toContain(pin);
    }
    expect(guide).toMatch(/exit code 4/i);
    expect(guide).toContain("| 4 |");
    expect(guide).toContain("| 9 |");
    expect(guide).toContain("| 10 |");
    expect(guide).toContain("detail.expected[0]");
    expect(guide).toMatch(/stop and take what the refusal names/i);
    // The three things an agent tries instead, each refused by name.
    expect(guide).toMatch(/do not retry the same ref/i);
    expect(guide).toMatch(/do not wait and try again/i);
    expect(guide).toMatch(/do not escalate to\s+.--steal-if-stale/i);
    // The policy that decides whether the plan binds, read rather than assumed.
    expect(guide).toContain("queue.policy");
    expect(guide).toMatch(/advisory. orders and explains and never\s+refuses/i);
    // And the two things the plan is NOT the agent's to touch.
    expect(guide).toMatch(/do not reorder the plan, and do not override it/i);
    expect(guide).toContain("--override -m");
  });

  /**
   * STA-153. An agent that believes it must close an epic by hand will either
   * forget (the bug) or "fix" an epic the tracker already closed. What is pinned
   * is the fact (parents follow their children), the thing the automatic close
   * CANNOT do (write the summary), and the escape hatch, so nobody reads
   * "automatic" as "you may not touch it".
   */
  it("teaches that parents close themselves, and what is still owed", () => {
    expect(guide).toMatch(/epic's status follows its children/i);
    expect(guide).toMatch(/never have to remember to close\s+one/i);
    expect(guide).toMatch(/last open child of a parent lands, the parent goes \`done\`/i);
    expect(guide).toMatch(/cancelled` only if every child was cancelled/i);
    expect(guide).toMatch(/no children.{0,40}untouched/is);
    // The summary is the part a close cannot write for you.
    expect(guide).toMatch(/write the summary/i);
    expect(guide).toContain("children_complete");
    // And closing one by hand is still allowed, and still wins afterwards.
    expect(guide).toMatch(/still allowed/i);
    expect(guide).toMatch(/idempotent/i);
    expect(guide).toMatch(/outranks/i);
  });

  it("teaches the identity rule and why a mismatch reads as idle", () => {
    expect(guide).toContain("STAPLE_AGENT");
    expect(guide).toMatch(/same value you claimed with for the entire session/i);
    // The consequence, not just the instruction — this is the bit that bit us.
    expect(guide).toMatch(/does not count as your activity/i);
    expect(guide).toMatch(/stealable/i);
  });

  it("teaches the worklog protocol with its three sections and SHAs", () => {
    expect(guide).toContain("worklog");
    expect(guide).toContain("## Done");
    expect(guide).toContain("## Next");
    expect(guide).toContain("## Files touched");
    expect(guide).toMatch(/revise it at every\s+milestone/i);
    expect(guide).toMatch(/commit SHAs/i);
    // The reason, which is what makes an agent actually do it.
    expect(guide).toMatch(/written at the end never survives a kill/i);
  });

  /**
   * STA-140. The guide is the only onboarding surface a cold harness is
   * guaranteed to find, and the single most expensive thing it can get wrong now
   * is assuming the seven statuses it saw in some other repo. What is pinned is
   * the instruction to LOOK (`staple statuses ls`), the rule that explains why
   * looking is enough (behaviour is the category's, not the id's), and the rule
   * that stops an agent reordering a human's board on its own initiative.
   */
  it("teaches that the vocabulary is per-workspace and must be read, not assumed", () => {
    expect(guide).toContain("staple statuses ls");
    expect(guide).toContain("staple kinds ls");
    expect(guide).toMatch(/configured per workspace/i);
    expect(guide).toMatch(/do not assume/i);
    // The category set, in full — an agent that knows it can reason about a
    // status nobody has told it about.
    for (const category of ["unstarted", "ready", "active", "review", "gated", "blocked", "cancelled"]) {
      expect(guide, category).toContain(category);
    }
    expect(guide).toMatch(/keys off the category, never off the id/i);
    // The edit surface, including the guard that makes removal safe.
    expect(guide).toContain("staple statuses add");
    expect(guide).toContain("staple statuses reorder");
    expect(guide).toContain("--migrate-to");
    // …and that editing it is a human's decision, like a steal is.
    expect(guide).toMatch(/only when a human asks/i);
    // The MCP half mirrors the CLI half, named so an agent with no shell can act.
    // STA-124: the guide has to teach DECLARING a kind, not just reading the
    // vocabulary — an agent that never passes --kind files everything as `task`
    // and the epic/bug distinction never gets made in the first place.
    expect(guide).toContain("staple new \"Login 500s on retry\" --kind bug");
    expect(guide).toContain("staple ls --kind epic");
    expect(guide).toMatch(/declared, never derived/i);
    expect(guide).toMatch(/default is `task`/i);
    for (const tool of ["list_statuses", "list_kinds", "update_statuses", "update_kinds"]) {
      expect(guide, tool).toContain(tool);
    }
  });

  it("teaches the branch pointer at checkout, and recording the branch that finds its pull requests", () => {
    expect(guide).toContain("Branch pointer");
    expect(guide).toMatch(/at checkout, record the branch and\s+the base commit on the ticket, and comment where the physical work lives/i);
    expect(guide).toMatch(/worktree/i);
    expect(guide).toMatch(/staple branch \S+ feat\/\S+ --base/);
    expect(guide).toMatch(/merged\s+pull request does not finish the ticket/i);
  });

  it("teaches the inbox QUEUED bucket and that a gated checkout is not retryable", () => {
    // The bucket is not BLOCKED, and the distinction is the whole point: one
    // waits on work, the other waits on a person.
    expect(guide).toContain("**QUEUED**");
    expect(guide).toMatch(/means something different\s+from BLOCKED/i);
    expect(guide).toContain("awaiting_approval");
    expect(guide).toContain("exit code 9");
    expect(guide).toContain("`gated`");
    // The three non-remedies, named, because each one is a thing an agent tries.
    expect(guide).toMatch(/will not clear by retrying, by waiting, or by\s+.--steal-if-stale/i);
  });

  it("teaches the gate step: park the work on a human, do not sit on the claim", () => {
    expect(guide).toContain("Approval gates");
    // Every verb rendered with THIS workspace's prefix, copy-pasteable as printed.
    for (const invocation of [
      "staple gate DEM-42 --owner VP",
      "staple approve DEM-42",
      "staple approve DEM-42 --children DEM-43,DEM-44",
      "staple request-changes DEM-42 -m",
    ]) {
      expect(guide, invocation).toContain(invocation);
    }
    // The instruction that replaces the STA-108 failure mode.
    expect(guide).toMatch(/how a design-first ticket ends\. Not with a held claim/i);
    expect(guide).toMatch(/looks stealable to the next agent/i);
    // A gate is refused on a leaf, and the refusal has a destination.
    expect(guide).toContain("staple status DEM-42 in_review");
    expect(guide).toMatch(/a gate with nobody to chase never opens/i);
    // The half everyone gets wrong: request-changes frees the parent only. STA-154
    // states it as the one sentence the CLI help, the MCP description and the web
    // UI's "Send back" button all carry, so the guide is pinned to that wording.
    expect(guide).toMatch(/keeps the queued children\s+parked until somebody approves/i);
    expect(guide).toMatch(/nobody is re-checked-out/i);
    // STA-154 eligibility: what a gate does NOT hold is as load-bearing as what it does.
    expect(guide).toMatch(/only open work is queued/i);
    expect(guide).toMatch(/nothing open left underneath it/i);
    // And the way back in.
    expect(guide).toMatch(/re-gating is how you resubmit/i);
    expect(guide).toContain("changes_requested");
  });

  it("describes claim liveness exactly as the surfaces report it", () => {
    expect(guide).toContain("held 2h · silent 45m");
    for (const field of ["heldBy", "lastActivityAt", "heldSeconds", "idleSeconds"]) {
      expect(guide, field).toContain(field);
    }
  });

  /**
   * STA-75. `claim.scope` is the one claim field whose whole purpose is to
   * change what an agent DOES, so a guide that shipped without it would leave
   * every agent inferring global exclusivity from a local checkout — the exact
   * failure the field was added to prevent.
   *
   * The assertion is on the meaning, not just the name: `"local"` is useless
   * unless the guide says it makes no promise about other machines.
   */
  it("tells an agent that a local claim is not a global lease", () => {
    expect(guide).toContain("claim.scope");
    expect(guide).toContain('scope: "local"');
    expect(guide).toContain('scope: "lease"');
    expect(guide).toContain("fencingToken");
    expect(guide).toContain("serverExpiresAt");
    // The consequence, spelled out, not left to be inferred from the field name.
    expect(guide).toMatch(/nothing about any other\s+machine/i);
    expect(guide).toMatch(/cloud lease acquire/);
  });

  it("presents steal/release as explicit affordances, never as policy", () => {
    expect(guide).toContain("--steal-if-stale");
    expect(guide).toContain("--if-stale");
    expect(guide).toContain("claim_stolen");
    expect(guide).toContain("claim_released_stale");
    expect(guide).toMatch(/only when a human says "continue\."/i);
    expect(guide).toMatch(/no sweeper, no daemon, no TTL/i);
    expect(guide).toMatch(/blockers still win/i);
    // And that an ordinary refusal is not an invitation to escalate.
    expect(guide).toMatch(/plain checkout of a stale claim is still refused/i);
  });

  it("wires MCP through the installed CLI rather than a checkout entry point", () => {
    const line = guide.split("\n").find((l) => l.includes("claude mcp add staple"));
    expect(line, "wiring one-liner").toBeTruthy();
    expect(line).toContain("STAPLE_AGENT=");
    expect(line).toContain("-- staple mcp");
    expect(line).not.toContain("npx tsx");
  });

  it("teaches autopilot runs: the three tiers, the one question, and the rules they share", () => {
    const section = guide.slice(guide.indexOf("## Autopilot runs"), guide.indexOf("## Wiring"));
    expect(section).toContain("staple run continue --json");
    for (const action of ["`take`", "`wait`", "`stop`"]) expect(section, action).toContain(action);
    expect(section).toMatch(/already checked out to you/);
    // The three tiers: headless driver, stop hook, instructions only.
    expect(section).toContain("staple run drive");
    expect(section).toContain("STAPLE_RUN_TICKET");
    expect(section).toContain("staple run hook install claude --print");
    expect(section).toContain("staple run hook bind");
    expect(section).toMatch(/C: these instructions/);
    // The rules: finish or state the failure, review first, never merge, stop means stop.
    expect(section).toContain("staple status DEM-42 in_review");
    expect(section).toContain("--outcome failed");
    expect(section).toContain("`review:`");
    expect(section).toMatch(/Never merge to master or main/);
    expect(section).toMatch(/Stop means stop/);
  });

  it("teaches a ticket on a flow, and that a ticket on none is worked as everything else here says", () => {
    const section = guide.slice(guide.indexOf("## Tickets on a flow"), guide.indexOf("## Findings and rulings on open work"));
    expect(section).toMatch(/on none, and everything else in this\s+guide holds for them unchanged/);
    for (const field of ["instructions", "command", "fix", "gates", "outcomes", "suggestedAgent", "reviewers", "newSession", "waitsOn", "flowMoved", "flowChanged", "floorChanged"]) expect(section, field).toContain(`\`${field}\``);
    for (const command of ["flow evidence DEM-42", "flow review DEM-42", "flow finding DEM-42", "flow gates DEM-42", "flow record DEM-42", "flow propose"]) expect(section, command).toContain(`staple ${command}`);
    for (const tool of ["record_flow_evidence", "check_flow_gate", "record_flow_outcome", "flow_write"]) expect(section, tool).toContain(`\`${tool}\``);
    // Who merges is the flow's to say, and only there.
    for (const merge of ["person", "agent-when-gates-pass", "not-here"]) expect(section, merge).toContain(`\`${merge}\``);
    expect(guide.slice(guide.indexOf("## Autopilot runs"))).toMatch(/Only a flow that has its agent merge says\s+otherwise/);
  });

  it("teaches instruction documents: how to make one, where they arrive, and which one wins", () => {
    const section = guide.slice(guide.indexOf("## Instructions"), guide.indexOf("## Approval gates"));
    expect(section).toContain("--instructions");
    expect(section).toContain("staple instructions DEM-42 --json");
    for (const surface of ["get_task", "checkout_task", "next_task", "continue_run"]) expect(section, surface).toContain(surface);
    expect(section).toMatch(/nearest wins/);
    expect(section).toContain("instructions_changed");
    expect(section).toContain("--no-instructions");
  });

  it("teaches when to show each view in the thread, and when not to", () => {
    const section = guide.slice(guide.indexOf("## Show your work in the thread"), guide.indexOf("## The pickup queue"));
    expect(section.length, "the section exists").toBeGreaterThan(100);
    // The three moments: after a CLI checkout, after a milestone, when a person asks what is next.
    expect(section).toMatch(/claim with the CLI, `staple checkout DEM-42` \(not after `checkout_task`, which drew the card\) \| `show_ticket`/);
    expect(section).toMatch(/staple attempt milestone DEM-42[^|]*record_attempt_event[^|]*\| `show_progress`/);
    expect(section).toMatch(/asks what is next[^|]*\| `show_queue`/);
    expect(section).toMatch(/asks what this conversation is tracking[^|]*\| `show_thread` with this conversation's `thread`/);
    // And the limits: no second card after checkout_task, no refresh loop, next_task for yourself.
    expect(section).toMatch(/do not follow `checkout_task` with `show_ticket`/);
    expect(section).toMatch(/only if you have\s+not shown that ticket's progress/);
    expect(section).toMatch(/Never call it in a\s+loop/);
    expect(section).toContain("`next_task`");
    expect(section).toContain("`Work DEM-42`");
    expect(section).toMatch(/MCP tools,\s+not CLI commands/);
    // The conversation rides on creates and claims; the thread card answers a person, never a loop.
    for (const tool of ["create_task", "capture_idea", "import_idea", "create_milestone", "checkout_task", "follow_items"]) expect(section, tool).toContain(`\`${tool}\``);
    expect(section).toMatch(/`binding`\s+when the host gives you a stable conversation identifier, otherwise the\s+`collection` key/);
    expect(section).toMatch(/`follow_items` without `thread`\s+saves the first\s+refs and answers with the key/);
    expect(section).toMatch(/Never use your agent name, a path or a session id as the binding/);
    expect(section).toMatch(/`show_thread` answers a person\.\*\* Do not show it after each create or claim,\s+and never call it to refresh/);
    // The loop points at it from the checkout step.
    const loop = guide.slice(guide.indexOf("## The loop"), guide.indexOf("## Show your work in the thread"));
    expect(loop).toMatch(/Then show the person what you took:\*\* call the MCP tool `show_ticket`/);
    expect(loop).toMatch(/Skip it after `checkout_task`, which already showed that card/);
    // And the wiring lists the views.
    const wiring = guide.slice(guide.indexOf("## Wiring"));
    for (const tool of ["show_ticket", "show_progress", "show_queue", "show_thread", "follow_items", "unfollow_items"]) expect(wiring, tool).toContain(`\`${tool}\``);
  });

  it("tells the reader their edits are safe", () => {
    expect(guide).toMatch(/will not\s+overwrite your changes/i);
  });

  /**
   * A row carried over from a plan written before staple ("write the spec, the person reviews it
   * before any code") reads like ordinary work, so an agent executes it and opens a repository
   * file as a docs-only pull request. The guide has to say where plans live and that such a row
   * goes back to the person instead.
   */
  it("teaches that plans and specs are staple records, and that a plan-as-file row goes to the person", () => {
    const section = sectionOf(guide, PLANS_HEADING);
    expect(section).toMatch(/^### Plans and specs are staple records\n\nA plan, spec or design write-up lives in staple\./);
    for (const key of ["context", "plan", "spec"]) expect(section, key).toContain(`\`${key}\``);
    expect(section).toMatch(/never a new\s+repository\s+file and never a docs-only pull request/i);
    expect(section).toMatch(/raise it with the person before you start/i);
    expect(section).toMatch(/carried over from a plan written before staple/i);
    expect(section).toMatch(/do not execute\s+the row as written/i);
    expect(section).toMatch(/never brief a worker\s+to commit plan files to the\s+repository/i);
  });

  it("puts staple's plan rule ahead of the repository's own plan folders, wherever .staple/ exists", () => {
    const section = sectionOf(guide, PLANS_HEADING);
    expect(section).toContain("`.staple/`");
    expect(section).toMatch(/takes precedence over\s+other plan locations/i);
    expect(section).toContain("`designs/`");
    expect(section).toContain("`plans/`");
  });

  it("lets the person ask for a repository copy as well, as the exception and never the default", () => {
    const section = sectionOf(guide, PLANS_HEADING);
    expect(section).toMatch(/explicit\s+request/i);
    expect(section).toMatch(/as a repository file\s+as well/i);
    expect(section).toMatch(/never\s+the default/i);
  });

  it("teaches the five dispositions of a finding, first match wins, and who classifies them", () => {
    const section = sectionOf(guide, FINDINGS_HEADING);
    const order = ["**Fix here**", "**Blocker**", "**Follow-up**", "**Independent**", "**Note only**"].map((name) => {
      const index = section.indexOf(name);
      expect(index, name).toBeGreaterThanOrEqual(0);
      return index;
    });
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(section).toMatch(/first\s+match\s+wins/i);
    expect(section).toMatch(/owner\s+of\s+the\s+ticket/i);
    expect(section).toMatch(/same\s+branch\s+and\s+pull\s+request/i);
    expect(section).toMatch(/half\s+the\s+ticket's\s+estimate/i);
    expect(section).toMatch(/workaround\s+is\s+a\s+stopgap/i);
  });

  it("teaches the flags that file a finding where it was found, and the finding: comment", () => {
    const section = sectionOf(guide, FINDINGS_HEADING);
    expect(section).toContain("--found-in DEM-42 --blocks");
    expect(section).toContain("--blocks <scope>");
    expect(section).toContain("`found_in`");
    expect(section).toContain("`blocks: true`");
    expect(section).toContain("Leave the follow-up detached");
    for (const word of ["--parent", "queue add", "milestone add", "high", "critical", "--scope follow-ups"]) expect(section).toContain(word);
    expect(section).not.toContain("queued next");
    expect(section).toContain("finding: <what> -> <disposition> (<where>)");
  });

  it("keeps a person's ruling on open work in that ticket", () => {
    const section = sectionOf(guide, FINDINGS_HEADING);
    expect(section).toMatch(/comment\s+on\s+that\s+ticket/i);
    expect(section).toMatch(/ruling\s+on\s+an\s+open\s+ticket\s+never\s+gets\s+its\s+own\s+ticket/i);
  });
});

// Agents filed brainstorms and unplanned capabilities as tickets (a structural key found while
// working one rung of a catalogue became work of its own). One routing table and one set of
// maturity rules, in every place an agent reads instructions, are what stop that.
describe("the guide routes new work to an idea or a ticket", () => {
  const guide = renderAgentsGuide({ slug: "demo", prefix: "DEM" });
  const rows = IDEA_ROUTING.split("\n").filter((line) => line.startsWith("| ") && !line.startsWith("| You have"));

  it("renders the routing under Planning, before the horizon steps", () => {
    const section = sectionOf(guide, ROUTING_HEADING);
    expect(section.replace(`${ROUTING_HEADING}\n\n`, "")).toBe(IDEA_ROUTING);
    expect(guide.indexOf("## Planning")).toBeLessThan(guide.indexOf(ROUTING_HEADING));
    expect(guide.indexOf(ROUTING_HEADING)).toBeLessThan(guide.indexOf("### Working a horizon"));
  });

  it("routes in order, first match wins: in-scope fix, defect or more of the same work, research, sparked idea, brainstorm, settled work", () => {
    expect(IDEA_ROUTING).toMatch(/^Decide what a new piece of work is before you file it\. First match wins\. The CLI column leaves out the leading `staple`/);
    const expected: Array<[RegExp, RegExp]> = [
      [/^\| What the findings rules fix here: something the ticket you hold needs to meet its criteria or outcome, a defect included/, /No new record: the fix goes in that ticket's branch and pull request \| none \| none \|$/],
      [/^\| A defect, a review finding the findings rules file \(a blocker, follow-up or independent one\), upkeep, or work the ticket's or its epic's plan already calls for/, /a finding is filed as the findings rules say \(`found_in`, and `blocks` for a blocker\) \|[^|]*`found_in`[^|]*\| `new <title> --kind bug`, `new <title> --found-in <ref>`/],
      [/^\| Research or a proof of concept for an idea still being worked out/, /`spike` ticket, linked to the idea as research \| `create_task` with `kind: "spike"`, then `start_idea` with `research` \| `new <title> --kind spike`, `idea adopt <idea> <ref> --research`/],
      [/^\| A new capability nobody planned, found while working a ticket/, /An idea sparked by that ticket \|[^|]*`capture_idea` with `sparked_by`[^|]*\| `idea new <title> --sparked-by <ref>`/],
      [/^\| A brainstorm: something to discuss/, /A raw idea \| `capture_idea` \| `idea new <title>`/],
      [/^\| Settled work: the breakdown of an idea the person marked shaped/, /for a shaped idea, Scaffold makes them \| `scaffold_idea`, `create_task` \| `idea scaffold <idea>`, `new <title>`/],
    ];
    expect(rows).toHaveLength(expected.length);
    for (const [index, [have, goes]] of expected.entries()) {
      const row = rows[index]!;
      expect(row, `row ${index + 1}`).toMatch(have);
      expect(row, `row ${index + 1}`).toMatch(goes);
    }
  });

  it("names the test for a discovery, the counter-example and the conversion, with no planning-off branch", () => {
    const text = IDEA_ROUTING.replace(/\s+/g, " ");
    expect(text).toMatch(/does this ticket need it to meet its criteria or outcome\? If not, is it a defect, a review finding, upkeep, or work the ticket's or its epic's plan already calls for\? Then it is a ticket\. If none of these, it is a new capability: an idea sparked by the ticket, never a ticket filed beside it/);
    expect(text).toMatch(/structural key naming its family\. Nobody planned that, so it is an idea sparked by the rung's ticket/);
    expect(text).toMatch(/Never file a ticket to hold a brainstorm/);
    expect(text).toMatch(/nobody has started becomes one with `convert_to_idea`/);
    expect(text).not.toMatch(/planning (on|off)/i);
  });

  it("teaches the maturity rules: capture is raw, enrichment explores, shaped is the person's", () => {
    const text = IDEA_ROUTING.replace(/\s+/g, " ");
    expect(text).toMatch(/\*\*Raw\*\*: captured for discussion[^*]*Capturing or importing it, and editing its title or brief, leave it raw/);
    expect(text).toMatch(/\*\*Exploring\*\*: being worked until every section is shaped\. Writing a plan section or a breakdown row, asking, answering or deferring a question, recording a decision, or linking research or a POC moves a raw idea to exploring by itself\. Do that work; never set the stage by hand/);
    expect(text).toMatch(/\*\*Shaped\*\*: brainstormed with the person, the details settled, with enough context and a plan for an agent to start\. Only the person marks an idea shaped/);
    expect(text).toMatch(/propose it \(`update_idea` with `propose_shaped`\)/);
    expect(text).toMatch(/Dropping an idea, restoring a dropped one and moving a shaped one back to exploring are the person's too/);
    expect(text).toMatch(/A shaped sub-idea can sit on any horizon while an idea above it is still exploring, but it is not scaffolded until every idea above it is shaped and every idea it or one above it waits on has shipped or been dropped/);
    expect(text).toMatch(/Research and POCs never start an idea or count as its delivery/);
  });
});

describe("the skill and the plan guide carry the same routing", () => {
  const words = (text: string) => text.replace(/\s+/g, " ");
  it.each([
    ["the shipped skill", join("skills", "staple", "SKILL.md")],
    ["docs/plan.md", join("docs", "plan.md")],
  ])("%s holds the routing table and maturity rules word for word", (_label, path) => {
    const text = readFileSync(join(import.meta.dirname, "..", path), "utf8");
    expect(words(text)).toContain(words(IDEA_ROUTING));
  });

  it("the skill sends ticket creation through it first", () => {
    const skill = readFileSync(join(import.meta.dirname, "..", "skills", "staple", "SKILL.md"), "utf8");
    const record = sectionOf(skill, "## Record, claim and work");
    expect(words(record)).toMatch(/Decide idea or ticket first \(above\)\. Before durable changes, create one/);
    expect(skill.indexOf("## Decide idea or ticket")).toBeLessThan(skill.indexOf("## Record, claim and work"));
  });
});

describe("the shipped skill teaches the same findings framework", () => {
  const skill = readFileSync(join(import.meta.dirname, "..", "skills", "staple", "SKILL.md"), "utf8");
  const section = sectionOf(skill, "## Classify review findings");

  it("names the five dispositions in order, the flags and the finding: comment", () => {
    const order = ["**Fix here**", "**Blocker**", "**Follow-up**", "**Independent**", "**Note only**"].map((name) => section.indexOf(name));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    for (const flag of ["`found_in`", "`blocks: true`", "--found-in <ref> --blocks", "--blocks <scope>"]) expect(section, flag).toContain(flag);
    expect(section).toContain("Leave the follow-up detached");
    for (const word of ["--parent", "queue add", "milestone add", "high", "critical", "--scope follow-ups"]) expect(section).toContain(word);
    expect(section).not.toContain("queued next");
    expect(section).toContain("finding: <what> -> <disposition> (<where>)");
    expect(section).toMatch(/ruling\s+on\s+an\s+open\s+ticket\s+never\s+gets\s+its\s+own\s+ticket/i);
  });
});

// An agent that treats its own mistake like any other write cancels it, which leaves it standing as
// a decision, or takes back somebody else's words. The guide and the skill state the same rules.
describe("the guide and the skill teach how a mistake is taken back", () => {
  const skill = readFileSync(join(import.meta.dirname, "..", "skills", "staple", "SKILL.md"), "utf8");
  describe.each([
    ["the guide", renderAgentsGuide({ slug: "demo", prefix: "DEM" }), "DEM-42"],
    ["the skill", skill, "<ref>"],
  ])("%s", (_label, text, ref) => {
    const words = () => sectionOf(text, MISTAKE_HEADING).replace(/\s+/g, " ");

    it("says where to read the experiment, and that feature_off is told to the person, never retried", () => {
      for (const read of ["`show_about`", "`get_setting` with `labs.retraction`", "`staple labs --json`"]) expect(words(), read).toContain(read);
      expect(words()).toMatch(/On `feature_off` \(exit 22\), do not retry: tell the person/);
    });

    it("lets an agent take back its own comment or document, on a ticket it holds, with a reason", () => {
      const own = words().slice(words().indexOf("**Yours to take back"), words().indexOf("**The person's"));
      expect(own).toMatch(/your own comment or document, on a ticket you hold, with a reason/);
      for (const [command, tool] of [
        ['staple comment retract <comment-id> --reason "<why>"', "retract_comment"],
        [`staple doc ${ref} <key> --revert <N> --reason "<why>"`, "revert_document"],
        [`staple doc ${ref} <key> --retract --reason "<why>"`, "retract_document"],
      ]) {
        expect(own).toContain(`\`${command}\``);
        expect(own).toContain(`\`${tool}\``);
      }
      expect(own).not.toContain("--person");
    });

    it("leaves void, unscaffold, an actor's work and every restore to the person, which the agent asks for", () => {
      const theirs = words().slice(words().indexOf("**The person's"));
      expect(theirs).toMatch(/Ask for it/);
      for (const [command, tool] of [
        ['staple void <ref> --reason "<why>" --person', "void_issue"],
        ['staple idea unscaffold <ref> --reason "<why>" --person', "unscaffold_idea"],
        ["staple retract --actor <name> --since 2h", "retract_actor"],
      ]) {
        expect(theirs).toContain(`\`${command}\``);
        expect(theirs).toContain(`\`${tool}\``);
      }
      expect(theirs).toMatch(/writes? nothing/);
      expect(theirs).toMatch(/Restoring anything is the person's too/);
    });

    it("forbids cancelling instead of voiding, touching another actor's output and passing --person", () => {
      expect(words()).toMatch(/\*\*Never cancel a mistake\.\*\* Cancelled means decided against/);
      expect(words()).toMatch(/\*\*Never take back another actor's output\.\*\*/);
      expect(words()).toMatch(/Never pass `--person` yourself/);
    });

    it("reads a sync-first refusal as sync, read again, then decide", () => {
      expect(words()).toMatch(/told to sync first[^.]*nothing was written\. Run `staple cloud sync`, read the document's revisions again, then decide/);
    });
  });
});

/** The text from `heading` up to the next heading. */
function sectionOf(text: string, heading: string): string {
  const start = text.indexOf(`${heading}\n`);
  expect(start, heading).toBeGreaterThanOrEqual(0);
  const end = text.indexOf("\n#", start + heading.length);
  return text.slice(start, end < 0 ? undefined : end);
}

// This repository keeps its own guide, edited by hand alongside the template. A rule the template
// gains has to reach it too, or the repo that ships the rule is the one place agents never read it.
describe("this repository's own guide", () => {
  it.each([
    ROUTING_HEADING, PLANS_HEADING, FINDINGS_HEADING, MISTAKE_HEADING, "## Show your work in the thread",
    "## Report your attempt", "## Labs experiments — read them, never switch them",
  ])("carries the template's %s section word for word", (heading) => {
    const own = readFileSync(join(import.meta.dirname, "..", ".staple", "AGENTS.md"), "utf8");
    expect(sectionOf(own, heading)).toBe(sectionOf(renderAgentsGuide({ slug: "staple", prefix: "STA" }), heading));
  });
});

// The guide's claims about the views are claims about the server: the tools it names exist,
// and the ones it says draw the ticket card by themselves do.
describe("the views the guide names are the server's", () => {
  it("lists show_ticket, show_progress, show_queue and show_thread with their views, checkout_task draws the card, the agent's reads draw nothing, and the descriptions carry the guide's moments", async () => {
    const harness = await startMcpClient({ home, cwd: scratch("views-cwd") });
    try {
      const tools = (await harness.client.listTools()).tools;
      const view = (name: string) => {
        const tool = tools.find((candidate) => candidate.name === name);
        expect(tool, name).toBeTruthy();
        return (tool?._meta?.ui as { resourceUri?: string } | undefined)?.resourceUri;
      };
      expect(view("show_ticket")).toBe("ui://staple/ticket");
      expect(view("show_progress")).toBe("ui://staple/progress");
      expect(view("show_queue")).toBe("ui://staple/queue");
      expect(view("show_thread")).toBe("ui://staple/thread");
      expect(view("checkout_task")).toBe("ui://staple/ticket");
      // The agent's own reads draw nothing: each view a host draws costs the person a prompt
      // in hosts that confirm a view's calls, and a card per read is noise anyway.
      for (const read of ["get_task", "inbox", "list_queue"]) expect(view(read), read).toBeUndefined();
      expect(view("next_task")).toBeUndefined();
      expect(view("record_attempt_event")).toBeUndefined();
      // Agents that never read the guide learn the same moments from the tool descriptions.
      const description = (name: string) => tools.find((candidate) => candidate.name === name)?.description ?? "";
      expect(description("show_ticket")).toMatch(/right after you claim a ticket with the CLI/);
      expect(description("show_ticket")).toMatch(/do not follow checkout_task with it/);
      expect(description("show_ticket")).toMatch(/hand on for review/);
      expect(description("show_progress")).toMatch(/after you record a milestone, unless you already showed/);
      expect(description("show_progress")).toMatch(/Do not call it in a loop/);
      expect(description("show_queue")).toMatch(/what to work on next[^.]*to pick work for yourself call next_task/);
      expect(description("checkout_task")).toMatch(/do not follow it with show_ticket/);
      expect(description("record_attempt_event")).toMatch(/After a milestone, show_progress[^.]*once/);
      expect(description("update_task")).toMatch(/in_review\), show_ticket/);
      expect(description("gate_task")).toMatch(/show_ticket on the parent/);
      expect(description("show_thread")).toMatch(/call it when a person asks what this conversation is tracking, what changed or what needs them here/);
      expect(description("show_thread")).toMatch(/Do not call it in a loop/);
      expect(description("follow_items")).toMatch(/create_task, capture_idea, create_milestone and checkout_task follow their item themselves when they carry thread/);
    } finally {
      await harness.close();
    }
  }, 60_000);
});

// What the guide says about taking a mistake back is a claim about the server too: the agent's three
// tools write, and the person's three only propose.
describe("the retraction tools the guide names are the server's", () => {
  it("lists three that write and three that only read", async () => {
    const harness = await startMcpClient({ home, cwd: scratch("retraction-cwd") });
    try {
      const tools = (await harness.client.listTools()).tools;
      const readOnly = (name: string) => tools.find((candidate) => candidate.name === name)?.annotations?.readOnlyHint;
      for (const own of ["retract_comment", "revert_document", "retract_document"]) expect(readOnly(own), own).toBe(false);
      for (const proposal of ["void_issue", "unscaffold_idea", "retract_actor"]) expect(readOnly(proposal), proposal).toBe(true);
    } finally {
      await harness.close();
    }
  }, 60_000);
});

// An agent that never opens the guide or the skill files work through these two tools.
describe("the filing tools carry the routing and the maturity rules", () => {
  it("create_task sends brainstorms and unplanned capabilities to capture_idea, capture_idea sends defects and in-scope gaps to create_task", async () => {
    const harness = await startMcpClient({ home, cwd: scratch("routing-cwd") });
    try {
      const tools = (await harness.client.listTools()).tools;
      const description = (name: string) => tools.find((candidate) => candidate.name === name)?.description ?? "";
      const create = description("create_task");
      expect(create).toMatch(/File a ticket for a defect \(kind bug\), for work a ticket's or its epic's plan already calls for that the ticket is correct without \(a review finding takes found_in\), for research or a POC on an idea \(a spike, then start_idea with research\) or for settled work/);
      expect(create).toMatch(/What the ticket you hold needs to meet its criteria or outcome is no new ticket: fix it in that ticket/);
      expect(create).toMatch(/A brainstorm, or a new capability nobody planned found while working a ticket, is an idea instead: capture_idea, with sparked_by naming the ticket/);
      expect(create).toMatch(/Never a ticket to hold a brainstorm; an unstarted ticket that should have been an idea converts with convert_to_idea/);
      expect(create).toMatch(/An idea starts raw, moves to exploring as its plan, questions, decisions or research are written, and only the person marks it shaped \(propose it with update_idea propose_shaped\)/);

      const capture = description("capture_idea");
      expect(capture).toMatch(/Capture a brainstorm \(something to discuss, a what-if, an outcome nobody has settled\) or a new capability nobody planned that turned up while working a ticket \(pass sparked_by\); never file a ticket to hold either/);
      expect(capture).toMatch(/What the ticket you hold needs to meet its criteria or outcome is fixed in that ticket, not captured\. A defect, work a ticket's or its epic's plan already calls for \(a review finding takes found_in\), research or a POC for an idea \(a spike linked with start_idea research\) and settled work are tickets instead \(create_task\)/);
      expect(capture).toMatch(/capture makes it raw \(an import and title or brief edits keep it raw\); writing a plan section or breakdown row, asking, answering or deferring a question, recording a decision or linking research moves it to exploring by itself/);
      expect(capture).toMatch(/shaped \(details settled, enough context and plan for an agent to start\) is only the person's, so propose it with update_idea propose_shaped once its plan passes the gate/);
      expect(capture).toMatch(/A shaped sub-idea may sit on any horizon but is not scaffolded until every idea above it is shaped and every idea it or one above it waits on has shipped or been dropped/);
    } finally {
      await harness.close();
    }
  }, 60_000);
});

describe("the guide in a repository", () => {
  it("keeps workspace selection portable and checkpointing ahead of completion in both guides", () => {
    const own = readFileSync(join(import.meta.dirname, "..", ".staple", "AGENTS.md"), "utf8");
    for (const body of [own, renderAgentsGuide({ slug: "staple", prefix: "STA" })]) {
      expect(body).not.toMatch(/STAPLE_DB=|\/Users\/|\/home\//);
      expect(body).toContain("staple hub ls --json");
      expect(body).toContain("--ws staple");
      const loop = sectionOf(body, "## The loop");
      expect(loop).toMatch(/staple estimate STA-42[\s\S]+staple checkout STA-42[\s\S]+staple checkpoint STA-42[\s\S]+staple done STA-42/);
    }
  });

  it("follows the printed order and keeps the first estimate through completion", () => {
    const dir = scratch("loop");
    const run = (...args: string[]) => {
      const result = cliIn(dir, ...args, "--agent", "guide-test", "--json");
      expect(result.status, result.stderr).toBe(0);
      return JSON.parse(result.stdout);
    };
    const { prefix, guidePath } = run("init");
    const { identifier } = run("new", "Try the protocol");
    const loop = sectionOf(readFileSync(guidePath, "utf8"), "## The loop");
    // Run the two examples in the order a cold reader encounters them.
    const steps = loop.match(/staple (?:estimate \S+ 2h|checkout \S+?)(?=`)/g) ?? [];
    expect(steps).toHaveLength(2);
    for (const step of steps) run(...step.replace(`${prefix}-42`, identifier).split(" ").slice(1));
    run("checkpoint", identifier, "--done", "Checked", "--next", "none", "--files", "none");
    run("done", identifier, "-m", "Checked");
    expect(run("show", identifier).predictionsAtStart.estimateSeconds).toBe(7200);
  });

  it("compares the stamped workspace guide and exports a separate candidate without replacing either file", () => {
    const dir = scratch("refresh");
    const { guidePath, prefix } = JSON.parse(cliIn(dir, "init", "--slug", "review-guide", "--json").stdout);
    const fresh = readFileSync(guidePath, "utf8");
    expect(fresh).toBe(renderAgentsGuide({ slug: "review-guide", prefix }));
    const current = cliIn(dir, "guide", "--json");
    expect(current.status, current.stderr).toBe(0);
    expect(JSON.parse(current.stdout)).toMatchObject({ guidePath, status: "current", diff: "", exportedTo: null });

    writeFileSync(guidePath, fresh.replaceAll("\n", "\r\n"));
    expect(JSON.parse(cliIn(dir, "guide", "--json").stdout).status).toBe("current");
    const local = "# Team rules\n";
    writeFileSync(guidePath, local);
    const before = readdirSync(join(dir, ".staple"));
    const preview = cliIn(dir, "guide");
    expect(preview.status, preview.stderr).toBe(0);
    expect(preview.stdout).toContain("-# Team rules");
    expect(preview.stdout).toContain("+# Working this repo with staple");
    expect(readdirSync(join(dir, ".staple"))).toEqual(before);
    const candidate = join(dir, "candidate.md");
    const result = cliIn(dir, "guide", "--export", "candidate.md", "--json");
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ status: "different", exportedTo: candidate });
    expect(readFileSync(candidate, "utf8")).toBe(fresh);
    writeFileSync(candidate, "manual merge in progress");
    for (const target of [candidate, guidePath]) {
      expect(cliIn(dir, "guide", "--export", target).status).toBe(4);
    }
    expect(readFileSync(candidate, "utf8")).toBe("manual merge in progress");
    expect(readFileSync(guidePath, "utf8")).toBe(local);
  });

  it("never initializes a workspace or follows a guide symlink during comparison", () => {
    const dir = scratch("absent");
    expect(cliIn(dir, "guide").status).toBe(3);
    expect(readdirSync(dir)).toEqual([]);
    const { guidePath } = JSON.parse(cliIn(dir, "init", "--json").stdout);
    rmSync(guidePath);
    expect(JSON.parse(cliIn(dir, "guide", "--json").stdout).status).toBe("missing");
    expect(existsSync(guidePath)).toBe(false);
    const other = join(dir, "other.md");
    writeFileSync(other, "private instructions");
    symlinkSync(other, guidePath);
    const result = cliIn(dir, "guide", "--json");
    expect(result.status).toBe(2);
    expect(result.stdout + result.stderr).not.toContain("private instructions");
  });
});

// ------------------------------------------------------------- never clobber

describe("writeAgentsGuide", () => {
  it("writes once and reports it", () => {
    const dir = scratch("write");
    const result = writeAgentsGuide(dir, { slug: "demo", prefix: "DEM" });
    expect(result.written).toBe(true);
    expect(result.path).toBe(join(dir, "AGENTS.md"));
    expect(readFileSync(result.path, "utf8")).toContain("Working this repo with staple");
  });

  it("leaves a dangling guide symlink and its target alone", () => {
    const dir = scratch("dangling");
    const target = join(dir, "missing.md");
    symlinkSync(target, join(dir, "AGENTS.md"));
    expect(writeAgentsGuide(dir, { slug: "demo", prefix: "DEM" }).written).toBe(false);
    expect(existsSync(target)).toBe(false);
  });

  it("keeps an existing file byte for byte", () => {
    const dir = scratch("keep");
    const path = join(dir, "AGENTS.md");
    writeFileSync(path, "# mine\n");
    const result = writeAgentsGuide(dir, { slug: "demo", prefix: "DEM" });
    expect(result.written).toBe(false);
    expect(readFileSync(path, "utf8")).toBe("# mine\n");
  });
});

// --------------------------------------------------------------- init: core

describe("initWorkspace", () => {
  it("drops the guide beside a repo workspace's db", () => {
    const dir = scratch("repo");
    const ws = initWorkspace({ dir });
    ws.store.db.close();

    expect(ws.guidePath).toBe(join(dir, ".staple", "AGENTS.md"));
    expect(ws.guideWritten).toBe(true);
    const body = readFileSync(ws.guidePath as string, "utf8");
    // Rendered with THIS workspace's identity, not a placeholder.
    expect(body).toContain(`\`${ws.store.slug}\``);
    expect(body).toContain(`${ws.store.prefix}-1`);
  });

  it("re-init preserves an edited guide and says so", () => {
    const dir = scratch("reinit");
    const first = initWorkspace({ dir });
    first.store.db.close();
    const path = first.guidePath as string;

    const edited = `${readFileSync(path, "utf8")}\n## House rules\nRun \`make check\` before done.\n`;
    writeFileSync(path, edited);

    const second = initWorkspace({ dir });
    second.store.db.close();
    expect(second.created).toBe(false);
    expect(second.guidePath).toBe(path);
    expect(second.guideWritten).toBe(false);
    expect(readFileSync(path, "utf8")).toBe(edited);
  });

  it("writes no guide for a global workspace", () => {
    const ws = initWorkspace({ global: true, slug: "guide-global" });
    ws.store.db.close();
    expect(ws.guidePath).toBeNull();
    expect(ws.guideWritten).toBe(false);
    expect(existsSync(join(stapleHome(), "workspaces", "AGENTS.md"))).toBe(false);
  });
});

// ---------------------------------------------------------------- init: CLI

describe("staple init (CLI)", () => {
  it("writes the guide and points at it", () => {
    const dir = scratch("cli");
    const result = cliIn(dir, "init");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(join(dir, ".staple", "AGENTS.md"));
    expect(result.stdout).toMatch(/Wrote the agent protocol guide/);
    expect(existsSync(join(dir, ".staple", "AGENTS.md"))).toBe(true);
  });

  it("says it kept an existing guide instead of silently skipping", () => {
    const dir = scratch("cli-reinit");
    expect(cliIn(dir, "init").status).toBe(0);
    writeFileSync(join(dir, ".staple", "AGENTS.md"), "# mine\n");

    const again = cliIn(dir, "init");
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toMatch(/Kept the existing/);
    expect(again.stdout).not.toMatch(/Wrote the agent protocol guide/);
    expect(readFileSync(join(dir, ".staple", "AGENTS.md"), "utf8")).toBe("# mine\n");
  });

  it("explains the absence for a global workspace", () => {
    const dir = scratch("cli-global");
    const result = cliIn(dir, "init", "--global", "guide-cli-global");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/no AGENTS\.md guide/);
    expect(existsSync(join(dir, ".staple"))).toBe(false);
  });
});

// ---------------------------------------------------------------- init: MCP

describe("init tool (MCP) matches the CLI", () => {
  it("writes the guide, reports the path, and keeps it on re-init", async () => {
    const repo = scratch("mcp");
    const cwd = scratch("mcp-cwd");
    const harness = await startMcpClient({ home, cwd, agent: "guide-agent" });
    try {
      const first = toolPayload(await harness.call("init", { dir: repo })) as Record<string, unknown>;
      expect(first.guidePath).toBe(join(repo, ".staple", "AGENTS.md"));
      expect(first.guideWritten).toBe(true);
      expect(readFileSync(first.guidePath as string, "utf8")).toContain("The worklog protocol");

      writeFileSync(first.guidePath as string, "# mine\n");
      const second = toolPayload(await harness.call("init", { dir: repo })) as Record<string, unknown>;
      expect(second.guideWritten).toBe(false);
      expect(second.guidePath).toBe(first.guidePath);
      expect(readFileSync(first.guidePath as string, "utf8")).toBe("# mine\n");

      // Global stays guide-less on this surface too.
      const global = toolPayload(
        await harness.call("init", { global: true, slug: "guide-mcp-global" }),
      ) as Record<string, unknown>;
      expect(global.guidePath).toBeNull();
      expect(global.guideWritten).toBe(false);
    } finally {
      await harness.close();
    }
  }, 60_000);
});
