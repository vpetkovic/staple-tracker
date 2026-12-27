/**
 * What a person and an agent do to a flow (`core/flow-actions.ts`): the one draft and its revision,
 * published versions, proposals, duplicates, where a flow applies, and who may do which.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { openDb } from "../src/core/db.js";
import { FLOW_WRITE_ACTIONS, readFlows, writeFlows, type FlowActor, type FlowSummary, type FlowVersionInfo } from "../src/core/flow-actions.js";
import { flowVersions, listFlows, readFlow } from "../src/core/flow-records.js";
import { resolveFlow, type FlowResolution } from "../src/core/flow-resolution.js";
import type { Flow, Stage } from "../src/core/flows/model.js";
import { STAPLE_DEFAULT_FLOW } from "../src/core/flows/staple-default.js";
import { parseFlow, serializeFlow } from "../src/core/flows/stored-form.js";
import { flowVersionId } from "../src/core/flows/version-id.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { StapleError } from "../src/core/types.js";
import { buildAndReview, path, withStage } from "./flow-fixtures.js";

const SAM: FlowActor = { actor: "sam", person: { via: "cli" } };
const BOT: FlowActor = { actor: "bot" };
let store: WorkspaceStore;
beforeEach(() => {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "test", "APP");
  store.addKind({ id: "milestone", label: "Milestone" });
});

const named = (name: string, flow: Flow = buildAndReview) => serializeFlow({ ...flow, name });
const write = (action: string, command: Record<string, unknown>, by = SAM) => writeFlows(store, { action, ...command }, by) as any;
const read = (action: string, command: Record<string, unknown> = {}) => readFlows(store, { action, ...command }) as any;
const show = (flow: string) => read("show", { flow });
const versionsOf = (flow: string): FlowVersionInfo[] => read("versions", { flow }).versions;

function refusal(call: () => unknown): { code: string; message: string; detail: any } {
  try {
    call();
  } catch (error) {
    if (error instanceof StapleError) return { code: error.code, message: error.message, detail: error.detail };
    throw error;
  }
  throw new Error("expected a refusal");
}

/** A new flow whose draft is `stored`. */
function drafted(stored = named("Build and review")): FlowSummary {
  const { flow } = write("duplicate", { flow: "staple-default", name: "New" });
  return write("draft", { flow: flow.id, stored, baseRevision: flow.revision }).flow;
}
function published(name = "Build and review"): FlowSummary {
  const flow = drafted(named(name));
  return write("publish", { flow: flow.id, baseRevision: flow.revision, note: "First version" }).flow;
}
const save = (flow: { id: string }, stored: string, by = SAM, more = {}) => write("draft", { flow: flow.id, stored, baseRevision: show(flow.id).revision, ...more }, by).flow as FlowSummary;
const publish = (flow: { id: string }, note = "Next", more = {}) => write("publish", { flow: flow.id, baseRevision: show(flow.id).revision, note, ...more });
const propose = (flow: { id: string }, stored = named("Proposed"), more = {}) => write("propose", { flow: flow.id, stored, note: "Adds a check", ...more }, BOT).proposal as { id: string; stale: boolean };

describe("the draft", () => {
  it("is one per flow, saved from the revision it was read at, and changes nothing a ticket follows", () => {
    const flow = published();
    const ticket = store.createIssue({ title: "Ticket" });
    write("scope", { flow: flow.id, scope: "workspace" });
    const given = resolveFlow(store, ticket.id);
    const saved = save(flow, named("Edited"));
    expect(saved.draft).toMatchObject({ name: "Edited", author: "sam", stale: false });
    expect(saved.revision).not.toBe(flow.revision);
    expect(resolveFlow(store, ticket.id)).toEqual(given);
    // Named after what is published, until this is.
    expect(saved.name).toBe("Build and review");
  });

  it("refuses a stale save, a stale discard and a stale publish, and keeps what is there", () => {
    const flow = published();
    save(flow, named("Theirs"));
    for (const [action, more] of [["draft", { stored: named("Mine") }], ["discard", {}], ["publish", { note: "Mine" }]] as const) {
      const refused = refusal(() => write(action, { flow: flow.id, baseRevision: flow.revision, ...more }));
      expect(refused, action).toMatchObject({ code: "revision_conflict", detail: { revision: show(flow.id).revision, draft: { author: "sam" } } });
    }
    expect(refusal(() => write("draft", { flow: flow.id, stored: named("Mine") })).message).toMatch(/needs baseRevision/);
    expect(parseFlow(show(flow.id).draft.stored).name).toBe("Theirs");
    expect(versionsOf(flow.id)).toHaveLength(1);
  });

  it("is not an agent's to replace when somebody else saved it", () => {
    const flow = published();
    save(flow, named("Sam's"));
    for (const action of ["draft", "discard"]) {
      expect(refusal(() => write(action, { flow: flow.id, stored: named("Bot's"), baseRevision: show(flow.id).revision }, BOT))).toMatchObject({ code: "conflict", detail: { author: "sam" } });
    }
    write("discard", { flow: flow.id, baseRevision: show(flow.id).revision });
    save(flow, named("Bot's"), BOT);
    expect(save(flow, named("Bot's again"), BOT).draft).toMatchObject({ author: "bot" });
    expect(show(flow.id).draft.author).toBe("bot");
  });

  it("is a person's whatever name an agent acts under, and one agent's is not another's", () => {
    const flow = published();
    const at = () => show(flow.id).revision;
    expect(save(flow, named("Sam's")).draft).toMatchObject({ author: "sam", person: true });
    for (const action of ["draft", "discard"]) {
      expect(refusal(() => write(action, { flow: flow.id, stored: named("Not Sam's"), baseRevision: at() }, { actor: "sam" })), action).toMatchObject({ code: "conflict", detail: { author: "sam" } });
    }
    expect(show(flow.id).draft.stored).toBe(named("Sam's"));
    write("discard", { flow: flow.id, baseRevision: at() });
    expect(save(flow, named("Bot's"), BOT).draft).toMatchObject({ author: "bot", person: false });
    expect(refusal(() => save(flow, named("Other's"), { actor: "other" })).code).toBe("conflict");
    expect(save(flow, named("Sam's after all")).draft).toMatchObject({ author: "sam", person: true });
  });

  it("has another revision once it is saved on another version, though it says the same", () => {
    const flow = published();
    save(flow, named("Mine"));
    publish(flow, "The bot's", { proposal: propose(flow).id });
    const { revision, draft } = show(flow.id);
    expect(draft.stale).toBe(true);
    expect(save(flow, named("Mine"))).toMatchObject({ draft: { stale: false } });
    expect(show(flow.id).revision).not.toBe(revision);
  });

  it("stays on the version its writer says it was made from, until it is saved on the one in effect", () => {
    const flow = published();
    save(flow, named("Mine"));
    const { versionId } = versionsOf(flow.id)[0]!;
    publish(flow, "The bot's", { proposal: propose(flow).id });
    expect(save(flow, named("Mine still"), SAM, { baseVersion: versionId })).toMatchObject({ draft: { stale: true, baseVersionId: versionId } });
    expect(refusal(() => publish(flow))).toMatchObject({ code: "revision_conflict", detail: { baseVersionId: versionId } });
    expect(save(flow, named("Mine still"), SAM, { baseVersion: "none" }).draft).toMatchObject({ stale: true, baseVersionId: null });
    expect(save(flow, named("Mine, on theirs"), SAM, { baseVersion: "current" }).draft!.stale).toBe(false);
    expect(refusal(() => save(flow, named("Mine"), SAM, { baseVersion: "9" })).code).toBe("not_found");
  });

  it("is stored canonically, saved with its problems, and refused when it is no flow", () => {
    const flow = published();
    const open = withStage("build", { outcomes: [path("pass", null)] });
    const { problems } = write("draft", { flow: flow.id, stored: JSON.stringify(JSON.parse(serializeFlow(open)), null, 2), baseRevision: flow.revision });
    expect(show(flow.id).draft.stored).toBe(serializeFlow(open));
    expect(problems[0]).toMatchObject({ stage: "build", outcome: 0, field: "to" });
    expect(show(flow.id).draft.problems).toEqual(problems);
    const baseRevision = show(flow.id).revision;
    expect(refusal(() => write("draft", { flow: flow.id, stored: "{", baseRevision })).code).toBe("validation");
    expect(refusal(() => write("draft", { flow: flow.id, stored: serializeFlow(STAPLE_DEFAULT_FLOW), baseRevision })).message).toMatch(/Leave `executes` out/);
    expect(refusal(() => write("draft", { flow: flow.id, stored: named("x".repeat(300_000)), baseRevision })).message).toMatch(/at most/);
    const before = Date.now();
    expect(Date.parse(save(flow, named("Dated")).draft!.savedAt)).toBeGreaterThanOrEqual(before);
  });

  it("is checked against the task types a ticket that follows it can have", () => {
    const flow = published();
    const forKind = (kind: string) => withStage("build", { outcomes: [path("pass", "checks", { when: [{ kind: "kind", fields: { kinds: [kind] } }] }), path("pass", "security")] });
    const problems = (kind: string) => write("draft", { flow: flow.id, stored: serializeFlow(forKind(kind)), baseRevision: show(flow.id).revision }).problems.map((problem: { message: string }) => problem.message).join(" ");
    expect(problems("bug")).toBe("");
    for (const kind of ["nothing", "milestone"]) expect(problems(kind)).toContain(`no ${kind} in this workspace`);
  });
});

describe("publishing", () => {
  it("mints a version with its note, its author and its text's id, and clears the draft", () => {
    const flow = published();
    save(flow, named("Second"));
    const { version } = publish(flow, "A second review");
    expect(version).toEqual({ versionId: flowVersionId(named("Second")), number: 2 });
    expect(show(flow.id)).toMatchObject({ name: "Second", draft: null, stored: named("Second"), published: { versionId: version.versionId, current: true } });
    expect(versionsOf(flow.id)).toMatchObject([
      { number: 1, author: "sam", note: "First version", current: false },
      { number: 2, author: "sam", note: "A second review", current: true },
    ]);
  });

  it("needs a note, a draft, something new in it and no problems", () => {
    const flow = published();
    const code = (more = {}) => refusal(() => write("publish", { flow: flow.id, baseRevision: show(flow.id).revision, note: "Next", ...more }));
    expect(code().message).toMatch(/no draft to publish/);
    save(flow, named("Build and review"));
    expect(code().message).toMatch(/already says/);
    save(flow, serializeFlow(withStage("build", { outcomes: [path("pass", null)] })));
    expect(code()).toMatchObject({ code: "validation", detail: { problems: expect.arrayContaining([expect.objectContaining({ stage: "build", field: "to" })]) } });
    expect(code({ note: "  " }).message).toMatch(/needs note/);
    expect(code({ note: "x".repeat(4_001) }).message).toMatch(/at most 4000 characters/);
    expect(versionsOf(flow.id)).toHaveLength(1);
  });

  it("refuses a person stage in a workspace with no review status", () => {
    store.removeStatus("in_review", { migrateTo: "in_progress" });
    const flow = drafted();
    expect(refusal(() => publish(flow)).message).toMatch(/needs a status in the Review category/);
  });

  it("refuses a draft made from an older version, as another device can leave one", () => {
    const flow = published();
    save(flow, named("Mine"));
    // What a pull does: the head moves, and the draft stays.
    store.journaled(() => {
      store.db.prepare("INSERT INTO flow_versions SELECT flow_id, 'fv_other', 2, stored, author, note, published_at FROM flow_versions WHERE flow_id = ?").run(flow.id);
      store.db.prepare("UPDATE flows SET head_version_id = 'fv_other' WHERE id = ?").run(flow.id);
    });
    expect(show(flow.id).draft.stale).toBe(true);
    expect(refusal(() => publish(flow))).toMatchObject({ code: "revision_conflict", detail: { headVersionId: "fv_other" } });
    save(flow, named("Mine, on theirs"));
    expect(publish(flow).version.number).toBe(3);
  });

  it("refuses a draft or a proposal that brings a removed stage's id back, as another device can leave one", () => {
    const flow = published();
    const [start, build, ...rest] = buildAndReview.stages as [Stage, Stage, ...Stage[]];
    const lint = named("Build and review", { ...buildAndReview, stages: [start, { ...build, outcomes: [path("pass", "lint")] }, { ...build, id: "lint", name: "Lint" }, ...rest] });
    save(flow, lint);
    publish(flow, "Adds lint");
    const { id } = propose(flow, lint.replace('"name":"Lint"', '"name":"Lint more"'));
    save(flow, named("Build and review", { ...buildAndReview, fields: { ...buildAndReview.fields, roundCap: 6 } }));
    const { versionId } = publish(flow, "Drops lint").version;
    // Begun on the version that had it, it is carried on; not on to the one that dropped it.
    expect(save(flow, lint, SAM, { baseVersion: "2" }).draft!.stale).toBe(true);
    const reused = { code: "validation", message: expect.stringContaining('has the id "lint", which a stage of v2 had'), detail: { stage: "lint" } };
    expect(refusal(() => save(flow, lint))).toMatchObject(reused);
    expect(refusal(() => write("adopt", { flow: flow.id, proposal: id, baseRevision: show(flow.id).revision, replace: true }))).toMatchObject(reused);
    store.journaled(() => {
      store.db.prepare("UPDATE flows SET draft = json_set(draft, '$.baseVersionId', ?) WHERE id = ?").run(versionId, flow.id);
      store.db.prepare("UPDATE flow_proposals SET base_version_id = ? WHERE id = ?").run(versionId, id);
    });
    expect(refusal(() => publish(flow))).toMatchObject(reused);
    expect(refusal(() => publish(flow, "Next", { proposal: id }))).toMatchObject(reused);
    expect(show(flow.id).published.number).toBe(3);
  });

  it("is for the people flows.publishers names, when it names any", () => {
    const flow = drafted();
    store.setSetting("flows.publishers", ["Alex"], "sam", { via: "cli" });
    expect(refusal(() => publish(flow))).toMatchObject({ code: "validation", message: expect.stringContaining("Alex") });
    expect(write("publish", { flow: flow.id, baseRevision: flow.revision, note: "First" }, { actor: "alex", person: { via: "cli" } }).version.number).toBe(1);
  });
});

describe("versions", () => {
  it("restore byte for byte into a draft, which asks before it replaces one", () => {
    const flow = published();
    const [first] = versionsOf(flow.id);
    save(flow, named("Second"));
    publish(flow);
    save(flow, named("Third"));
    const restore = (more = {}) => write("restore", { flow: flow.id, version: "v1", baseRevision: show(flow.id).revision, ...more });
    expect(refusal(() => restore({ baseRevision: flow.revision, replace: true })).code).toBe("revision_conflict");
    expect(refusal(restore)).toMatchObject({ code: "conflict", detail: { author: "sam", confirm: "replace" } });
    expect(parseFlow(show(flow.id).draft.stored).name).toBe("Third");
    restore({ replace: true });
    expect(flowVersionId(show(flow.id).draft.stored)).toBe(first!.versionId);
    expect(show(flow.id).published.number).toBe(2);
    // The text the flow already published is the version it already has.
    expect(publish(flow, "Back to the first").version).toEqual({ versionId: first!.versionId, number: 1 });
    expect(versionsOf(flow.id).map(({ current }) => current)).toEqual([true, false]);
  });

  it("say who put them in effect last, when and why, and every time before", () => {
    const flow = published();
    const { versionId } = versionsOf(flow.id)[0]!;
    save(flow, named("Second"));
    publish(flow, "Two");
    const alex: FlowActor = { actor: "alex", person: { via: "cli" } };
    write("restore", { flow: flow.id, version: "1", baseRevision: show(flow.id).revision }, alex);
    write("publish", { flow: flow.id, baseRevision: show(flow.id).revision, note: "Two broke reviews" }, alex);
    const [one, two] = versionsOf(flow.id);
    expect(one).toMatchObject({
      versionId, author: "alex", note: "Two broke reviews", current: true,
      publications: [{ author: "alex", note: "Two broke reviews" }, { author: "sam", note: "First version" }],
    });
    expect(two).toMatchObject({ author: "sam", note: "Two", current: false, publications: [{ note: "Two" }] });
    expect(show(flow.id).published).toEqual(one);
  });

  it("compare as indented text, a version, the draft or a proposal", () => {
    const flow = published();
    save(flow, named("Second"));
    const { id } = propose(flow);
    const compared = read("compare", { flow: flow.id });
    expect([compared.from.label, compared.to.label]).toEqual(["v1", "draft"]);
    const lines = (text: string) => text.split("\n");
    expect(lines(compared.from.text).filter((line) => !lines(compared.to.text).includes(line))).toEqual(['  "name": "Build and review",']);
    expect(JSON.parse(compared.to.text)).toEqual(JSON.parse(named("Second")));
    expect(read("compare", { flow: flow.id, from: "1", to: id.slice(0, 8) }).to.text).toContain('"name": "Proposed"');
    expect(read("version", { flow: flow.id, version: versionsOf(flow.id)[0]!.versionId })).toMatchObject({ number: 1, stored: named("Build and review") });
    expect(refusal(() => read("version", { flow: flow.id, version: "9" })).code).toBe("not_found");
    expect(read("compare", { flow: flow.id, from: "Current", to: "DRAFT" })).toEqual(compared);
    // Two proposals whose ids start alike are not guessed between.
    const { id: other } = propose(flow, named("Another"));
    for (const [from, to] of [[id, "aaaaaaaa-1"], [other, "aaaaaaaa-2"]] as const) store.db.prepare("UPDATE flow_proposals SET id = ? WHERE id = ?").run(to, from);
    for (const call of [() => read("compare", { flow: flow.id, to: "aaaaaaaa" }), () => write("dismiss", { flow: flow.id, proposal: "aaaaaaaa" })]) expect(refusal(call).message).toMatch(/more than one proposal/);
    expect(read("compare", { flow: flow.id, to: "aaaaaaaa-2" }).to.label).toBe("proposal aaaaaaaa");
  });

  it("keeps a block this build does not know as it is written, in what it shows", () => {
    const flow = published();
    const stored = named("Newer").replace('"gates":[]', '"gates":[{"kind":"from-the-future","weight":1.0,"why":"\\u00e9"}]');
    save(flow, stored);
    expect(show(flow.id).draft.stored).toBe(stored);
    expect(read("compare", { flow: flow.id }).to.text).toContain('"weight": 1.0,\n          "why": "\\u00e9"');
  });
});

describe("proposals", () => {
  it("wait beside a person's draft, as many as there are", () => {
    const flow = published();
    save(flow, named("Sam's"));
    const [one, two] = [propose(flow), propose(flow, named("Another"))];
    expect(show(flow.id)).toMatchObject({
      waitingProposals: 2, draft: { author: "sam", stored: named("Sam's") },
      proposals: [{ id: one!.id, proposedBy: "bot", note: "Adds a check", stale: false, decision: null }, { id: two!.id }],
    });
    expect(refusal(() => propose(flow, named("Build and review"))).message).toMatch(/already says/);
    expect(refusal(() => write("propose", { flow: flow.id, stored: named("P") }, BOT)).message).toMatch(/needs note/);
    expect(refusal(() => propose(flow, named("P"), { baseVersion: "fv_nowhere" })).code).toBe("not_found");
    const { versionId } = versionsOf(flow.id)[0]!;
    for (const baseVersion of ["1", "v1", "current", versionId.slice(0, 12), versionId]) {
      expect(propose(flow, named("P"), { baseVersion })).toMatchObject({ baseVersionId: versionId, stale: false });
    }
  });

  it("publish as they stand, leaving the draft where it was", () => {
    const flow = published();
    save(flow, named("Sam's"));
    const { id } = propose(flow);
    expect(publish(flow, "Took the bot's", { proposal: id.slice(0, 8) }).version.number).toBe(2);
    expect(show(flow.id)).toMatchObject({ name: "Proposed", draft: { stale: true, stored: named("Sam's") }, waitingProposals: 0, proposals: [{ decision: { state: "published", by: "sam" } }] });
  });

  it("go stale when another version is published, and are adopted before they are", () => {
    const flow = published();
    const { id } = propose(flow);
    save(flow, named("Second"));
    publish(flow);
    expect(show(flow.id).proposals).toMatchObject([{ id, stale: true, baseVersionId: versionsOf(flow.id)[0]!.versionId }]);
    expect(refusal(() => publish(flow, "Bot's", { proposal: id }))).toMatchObject({ code: "revision_conflict", message: expect.stringContaining("Adopt it") });

    save(flow, named("Sam's"));
    const adopt = (more = {}) => write("adopt", { flow: flow.id, proposal: id, baseRevision: show(flow.id).revision, ...more });
    expect(refusal(() => adopt({ baseRevision: flow.revision, replace: true })).code).toBe("revision_conflict");
    expect(refusal(adopt)).toMatchObject({ code: "conflict", detail: { confirm: "replace" } });
    expect(show(flow.id).draft.stored).toBe(named("Sam's"));
    adopt({ replace: true });
    expect(show(flow.id)).toMatchObject({ draft: { stored: named("Proposed"), stale: false }, proposals: [{ decision: { state: "adopted", by: "sam" } }] });
    expect(publish(flow).version.number).toBe(3);
  });

  it("are dismissed with who and why, once", () => {
    const flow = published();
    const { id } = propose(flow);
    expect(refusal(() => write("dismiss", { flow: flow.id, proposal: id.slice(0, 7) })).code).toBe("not_found");
    write("dismiss", { flow: flow.id, proposal: id, note: "Not yet" });
    expect(show(flow.id).proposals).toMatchObject([{ decision: { state: "dismissed", by: "sam", note: "Not yet", at: expect.any(String) } }]);
    expect(refusal(() => write("dismiss", { flow: flow.id, proposal: id }))).toMatchObject({ code: "conflict", message: expect.stringContaining("already dismissed") });
    expect(refusal(() => publish(flow, "Anyway", { proposal: id })).code).toBe("conflict");
  });
});

describe("who decides", () => {
  it("refuses an agent everything that changes what agents follow, and writes nothing", () => {
    const flow = published();
    const { id } = propose(flow);
    save(flow, named("Bot's"), SAM);
    const before = store.db.prepare("SELECT total_changes() AS n").get();
    for (const action of ["publish", "restore", "adopt", "dismiss", "scope", "remove"]) {
      const refused = refusal(() => write(action, { flow: flow.id, proposal: id, version: "1", scope: "workspace", note: "Now", replace: true, baseRevision: show(flow.id).revision }, BOT));
      expect(refused, action).toMatchObject({ code: "validation", message: expect.stringMatching(/^Only a person can/), detail: { action } });
    }
    expect(store.db.prepare("SELECT total_changes() AS n").get()).toEqual(before);
  });

  it("lets a person keep agents out altogether", () => {
    const flow = published();
    store.setSetting("flows.agentProposals", false, "sam", { via: "cli" });
    for (const [action, more] of [["propose", { note: "Why" }], ["draft", { baseRevision: flow.revision }], ["discard", { baseRevision: flow.revision }], ["duplicate", {}]] as const) {
      expect(refusal(() => write(action, { flow: flow.id, ...(action === "duplicate" || action === "discard" ? {} : { stored: named("P") }), ...more }, BOT)).message, action).toMatch(/flows\.agentProposals off/);
    }
    save(flow, named("Sam's"));
  });

  it("says who did what, on this device's event log", () => {
    const flow = published();
    propose(flow);
    const events = store.listEvents(0, 500).filter((event) => event.kind === "flow_changed").map(({ actor, payload }) => [actor, payload.action, payload.name]);
    expect(events).toEqual([["sam", "duplicate", "New"], ["sam", "draft", "Build and review"], ["sam", "publish", "Build and review"], ["bot", "propose", "Build and review"]]);
  });
});

describe("Staple's default flow", () => {
  it("is listed first, read like any other and never written", () => {
    published();
    expect(read("list").flows[0]).toMatchObject({ id: "staple-default", name: "Staple default", builtIn: true, protected: true, appliesTo: [{ kind: "workspace" }], published: { number: 1 }, draft: null });
    expect(show("Staple default").stored).toBe(serializeFlow(STAPLE_DEFAULT_FLOW));
    expect(versionsOf("staple-default")).toMatchObject([{ author: "staple", current: true }]);
    for (const action of FLOW_WRITE_ACTIONS.filter((each) => each !== "duplicate" && each !== "move")) {
      const refused = refusal(() => write(action, { flow: "staple-default", stored: named("Mine"), baseRevision: "fr_0", note: "Mine", version: "1", proposal: "p", scope: "none" }));
      expect(refused, action).toMatchObject({ code: "validation", message: expect.stringContaining("protected") });
    }
    expect(listFlows(store.db)).toHaveLength(1);
  });

  it("duplicates into a draft a person can publish as it is, which applies nowhere", () => {
    const { flow, problems } = write("duplicate", { flow: "staple-default" });
    expect(flow).toMatchObject({ name: "Staple default copy", builtIn: false, protected: false, published: null, appliesTo: [], draft: { author: "sam", baseVersionId: null } });
    expect(problems).toEqual([]);
    const copy = parseFlow(show(flow.id).draft.stored);
    expect(copy.executes).toBeUndefined();
    expect(copy.fields.escalationOwner).toBe("sam");
    expect(publish(flow, "Ours").version.number).toBe(1);
    // An agent is nobody to wait on, so its copy says one is missing.
    expect(write("duplicate", { flow: "staple-default" }, BOT).problems).toMatchObject([{ field: "escalationOwner" }]);
  });

  it("starts it with the workspace's settings for a new flow, and any other copy with the owner it lacks alone", () => {
    const set = (value: unknown, person: { via: string } | null = { via: "cli" }) => store.setSetting("flows.defaultsForNew", value, "sam", person);
    set({ roundCap: 5, escalationOwner: "kim", merge: "agent-when-gates-pass", independence: "provider" });
    const copied = (flow: string, by = SAM) => parseFlow(show(write("duplicate", { flow }, by).flow.id).draft.stored);
    for (const by of [SAM, BOT]) {
      const { fields, stages } = copied("staple-default", by);
      expect(fields).toEqual({ roundCap: 5, escalationOwner: "kim", merge: "agent-when-gates-pass" });
      expect(stages.find(({ id }) => id === "in-review")).toMatchObject({ fields: { reviewers: [{ id: "reviewer", fields: { name: "Reviewer", independence: "provider" } }] } });
    }
    const flow = published();
    expect(copied(flow.id).fields).toEqual(buildAndReview.fields);
    const nobodys = write("duplicate", { flow: "staple-default" }).flow;
    write("draft", { flow: nobodys.id, stored: serializeFlow({ ...buildAndReview, fields: { roundCap: 2, escalationOwner: "", merge: "person" } }), baseRevision: nobodys.revision });
    expect(copied(nobodys.id).fields).toEqual({ roundCap: 2, escalationOwner: "kim", merge: "person" });

    for (const [value, why] of [[{ roundcap: 5 }, /has no "roundcap"/], [{ roundCap: 0 }, /roundCap 0\. It is 1 to 20/], [{ merge: "bot" }, /merge "bot"\. It is one of person, agent-when-gates-pass/], [[], /must be an object/]] as const) {
      expect(() => set(value), JSON.stringify(value)).toThrow(why);
    }
    expect(() => set({ roundCap: 2 }, null)).toThrow(/Only a person/);
  });
});

describe("duplicating any other flow", () => {
  it("copies the published text, or a version of it, under a name of its own", () => {
    const flow = published();
    save(flow, named("Second"));
    expect(write("duplicate", { flow: flow.id }).flow.name).toBe("Build and review copy");
    publish(flow);
    const { flow: copy } = write("duplicate", { flow: flow.id, version: "1", name: "Ours" });
    expect(show(copy.id).draft.stored).toBe(named("Ours"));
    expect(show(flow.id).name).toBe("Second");
    // A draft put where a working flow is would leave its tickets with none.
    expect(refusal(() => write("duplicate", { flow: flow.id, scope: "workspace" })).message).toMatch(/applies nowhere until it is published/);
  });

  it("refuses a copy too large to send, one of nothing, and one of a flow a newer Staple wrote", () => {
    const flow = published();
    expect(refusal(() => write("duplicate", { flow: flow.id, name: "n".repeat(300_000) }, BOT)).message).toMatch(/at most/);
    const { flow: empty } = write("duplicate", { flow: flow.id, name: "Empty" });
    write("discard", { flow: empty.id, baseRevision: empty.revision });
    expect(refusal(() => write("duplicate", { flow: empty.id })).message).toMatch(/nothing to copy/);
    save(flow, named("Newer").replace('"schema":1', '"schema":99'));
    store.db.prepare("UPDATE flows SET head_version_id = NULL WHERE id = ?").run(flow.id);
    expect(refusal(() => write("duplicate", { flow: flow.id })).message).toMatch(/A newer Staple wrote/);
  });
});

describe("where a flow applies", () => {
  it("is nowhere until it is published, and moves without touching where others apply", () => {
    const [bugs, tasks] = [published("Bugs"), published("Tasks")];
    const draft = drafted(named("Not yet"));
    write("scope", { flow: bugs.id, scope: "kind:bug" });
    write("scope", { flow: tasks.id, scope: "kind:task" });
    const ticket = store.createIssue({ title: "Ticket" });
    for (const scope of ["kind:bug", "workspace", ticket.identifier]) {
      expect(refusal(() => write("scope", { flow: draft.id, scope, replace: true })), scope).toMatchObject({ code: "validation", detail: { reason: "unpublished" } });
    }
    write("scope", { flow: bugs.id, scope: "kind:spike" });
    expect(store.getSetting("flows.byKind")).toEqual({ task: tasks.id, spike: bugs.id });
  });

  it("is one place at a time, and asks before it takes another flow's", () => {
    const [one, two] = [published("One"), published("Two")];
    const epic = store.createIssue({ title: "Epic", kind: "epic" });
    const places = (flow: { id: string }) => show(flow.id).appliesTo.map((place: any) => place.ref ?? place.id ?? place.kind);
    for (const where of [epic.identifier, "kind:bug", "workspace"]) {
      write("scope", { flow: one.id, scope: where });
      expect(places(one)).toEqual([where.replace("kind:", "")]);
      expect(refusal(() => write("scope", { flow: two.id, scope: where }))).toMatchObject({ code: "conflict", message: expect.stringContaining("One already applies there") });
      write("scope", { flow: two.id, scope: where, replace: true });
      expect([places(one), places(two)]).toEqual([[], [where.replace("kind:", "")]]);
    }
    write("scope", { flow: two.id, scope: "none" });
    expect(places(two)).toEqual([]);
    expect(store.settingValue("flows.default").source).toBe("default");
    expect(store.settingValue("flows.byKind").source).toBe("default");
  });

  it("is never an idea, a milestone's own type or a type that is not there", () => {
    const flow = published();
    store.plan().upgradeRecords();
    const idea = store.plan().capture({ title: "Later" }, "sam", { person: { via: "cli" } });
    for (const scope of [idea.id, "kind:milestone", "kind:idea", "kind:nothing"]) expect(refusal(() => write("scope", { flow: flow.id, scope })).code, scope).toBe("validation");
    const milestone = store.createIssue({ title: "Release", kind: "milestone" });
    expect(write("scope", { flow: flow.id, scope: milestone.identifier }).flow.appliesTo).toMatchObject([{ kind: "issue", ref: milestone.identifier }]);
  });

  it("comes with a publish when the person says so, or not at all", () => {
    const [one, two] = [published("One"), drafted(named("Two"))];
    write("scope", { flow: one.id, scope: "workspace" });
    expect(refusal(() => publish(two, "First", { scope: "workspace" })).code).toBe("conflict");
    expect(versionsOf(two.id)).toEqual([]);
    publish(two, "First", { scope: "workspace", replace: true });
    const resolution: FlowResolution = read("resolve", { ref: store.createIssue({ title: "Ticket" }).identifier });
    expect(resolution.flow).toMatchObject({ flowId: two.id, source: { kind: "workspace" } });
  });
});

describe("a flow that is gone", () => {
  it("leaves its versions, and nothing follows it", () => {
    const flow = published();
    write("scope", { flow: flow.id, scope: "workspace" });
    const { versionId } = versionsOf(flow.id)[0]!;
    expect(write("remove", { flow: flow.id }).flow).toMatchObject({ retired: true, appliesTo: [] });
    expect(store.settingValue("flows.default")).toMatchObject({ value: "staple-default", source: "default" });
    expect(resolveFlow(store, store.createIssue({ title: "Ticket" }).id).flow!.source.kind).toBe("built-in");
    expect(read("list").flows.map((each: FlowSummary) => each.id)).toEqual(["staple-default"]);
    expect(read("list", { all: true }).flows).toHaveLength(2);
    expect(flowVersions(store.db, flow.id).map((held) => held.versionId)).toEqual([versionId]);
    expect(refusal(() => save(flow, named("Again"))).message).toMatch(/was removed/);
    expect(write("duplicate", { flow: flow.id }).flow.name).toBe("Build and review copy");
  });

  it("is not removed by who has not seen what it is now, and answers the proposals that waited on it", () => {
    const flow = drafted();
    const { revision } = show(flow.id);
    const { id } = propose(flow);
    publish(flow, "Meanwhile");
    expect(refusal(() => write("remove", { flow: flow.id, baseRevision: revision })).code).toBe("revision_conflict");
    expect(show(flow.id)).toMatchObject({ retired: false, proposals: [{ id, decision: null }] });
    write("remove", { flow: flow.id, baseRevision: show(flow.id).revision, note: "Never needed" });
    expect(show(flow.id)).toMatchObject({ retired: true, waitingProposals: 0, proposals: [{ id, decision: { state: "dismissed", by: "sam", note: "Never needed" } }] });
  });

  it("is retired with the ticket it was set on, versions and all", () => {
    const flow = published();
    const ticket = store.createIssue({ title: "Ticket" });
    write("scope", { flow: flow.id, scope: ticket.identifier });
    store.db.prepare("DELETE FROM issues WHERE id = ?").run(ticket.id);
    expect(show(flow.id)).toMatchObject({ retired: true, appliesTo: [], published: { number: 1 } });
    expect(read("list").flows).toHaveLength(1);
    expect(versionsOf(flow.id)).toHaveLength(1);
    expect(readFlow(store.db, flow.id)!.retiredAt).toBeNull();
    // Gone is gone: no write reaches it, no name finds it, and nothing can be pointed at it.
    for (const [action, more] of [["draft", { stored: named("Still") }], ["publish", { note: "Still" }], ["scope", { scope: "workspace" }], ["remove", {}]] as const) {
      expect(refusal(() => write(action, { flow: flow.id, baseRevision: show(flow.id).revision, ...more })).message, action).toMatch(/went with the ticket/);
    }
    expect(refusal(() => show("Build and review")).code).toBe("not_found");
    expect(refusal(() => store.setSetting("flows.default", flow.id, "sam", { via: "cli" })).code).toBe("validation");
    expect(write("duplicate", { flow: flow.id }).flow.retired).toBe(false);
  });
});

describe("a flow set on something voided", () => {
  const VOID = { person: { via: "cli" } } as const;
  beforeEach(() => store.setSetting("labs.retraction", true, "sam", { via: "cli" }));

  it("rests while the ticket is voided, and is back when the ticket is", () => {
    const flow = published();
    const epic = store.createIssue({ title: "Epic", kind: "epic" });
    write("scope", { flow: flow.id, scope: epic.identifier });
    store.voids().void(epic.id, { reason: "Filed twice" }, "sam", VOID);
    expect(show(flow.id)).toMatchObject({ retired: true, appliesTo: [], published: { number: 1 } });
    expect(refusal(() => save(flow, named("Still"))).message).toMatch(/went with the ticket/);
    store.voids().restore(epic.id, "sam", VOID);
    expect(show(flow.id)).toMatchObject({ retired: false, appliesTo: [{ ref: epic.identifier }] });
    expect(resolveFlow(store, store.createIssue({ title: "Ticket", parent: epic.id }).id).flow).toMatchObject({ flowId: flow.id, source: { kind: "parent" } });
  });

  it("cannot be set there", () => {
    const flow = published();
    const ticket = store.createIssue({ title: "Mistake" });
    store.voids().void(ticket.id, { reason: "Filed twice" }, "sam", VOID);
    expect(refusal(() => write("scope", { flow: flow.id, scope: ticket.identifier })).message).toMatch(/was voided by sam/);
    expect(show(flow.id).appliesTo).toEqual([]);
  });
});

describe("naming a flow", () => {
  it("refuses a name that is not one line, or that already names a ticket or Staple's own", () => {
    const flow = published();
    for (const name of ["Two\nlines", "Bell\u0007", "Line\u2028break", "APP-12", "xyz-3", "12", "I-APP-4", "Staple default", "staple-default"]) {
      expect(refusal(() => write("duplicate", { flow: flow.id, name })), JSON.stringify(name)).toMatchObject({ code: "validation", detail: { field: "name" } });
      expect(refusal(() => save(flow, named(name))).code, JSON.stringify(name)).toBe("validation");
      expect(refusal(() => propose(flow, named(name))).code, JSON.stringify(name)).toBe("validation");
    }
    expect(write("duplicate", { flow: flow.id, name: "Größe 12" }).flow.name).toBe("Größe 12");
  });

  it("takes its id, the start of it or its name, and refuses to guess", () => {
    const [one, two] = [published("One"), published("Two")];
    for (const name of [one.id, one.id.slice(0, 8), "one"]) expect(show(name).id).toBe(one.id);
    save(two, named("One"));
    publish(two);
    expect(refusal(() => show("One"))).toMatchObject({ code: "validation", detail: { flows: expect.arrayContaining([one.id, two.id]) } });
    expect(refusal(() => show("Three")).code).toBe("not_found");
    expect(refusal(() => read("show", { flow: "One", surprise: 1 })).code).toBe("validation");
    expect(refusal(() => read("publish", { flow: "One" })).message).toMatch(/not one of/);
  });
});
