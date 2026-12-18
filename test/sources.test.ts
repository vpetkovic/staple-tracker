import { execFileSync } from "node:child_process";
import { sourceRepositories } from "../src/core/source-repositories.js";
import { runCliAsync } from "./fixtures/contract-support.js";
import { startUiServer } from "../src/ui/server.js";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { workspaceAttention } from "../src/core/attention.js";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { moveIdentifier } from "../src/core/identifier-moves.js";
import { editSource, sourceView } from "../src/core/sources.js";
import { initWorkspace } from "../src/core/workspace.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet } from "./fixtures/sync-machines.js";

let fleet: Fleet;
const manual = { kind: "manual", name: "SDK surface" };
function setup() {
  const repo = randomUUID();
  fleet = new Fleet(new FakeSyncServer({ repositoryId: repo }), repo);
  const a = fleet.machine("a");
  const store = a.store;
  const flag = (value: boolean) => store.setSetting("labs.coordination", value, "sam", { via: "settings" });
  flag(true);
  const producer = store.createIssue({ title: "Publish SDK" });
  const consumer = store.createIssue({ title: "Use SDK" });
  const link = (id: string, ref = producer.id) => store.relation("set", { producer: ref, consumer: id, type: "contract" });
  const view = () => sourceView(store, producer.id);
  const edit = (input: unknown) => editSource(store, producer.id, input, "lee");
  const row = () => store.queue().effectiveQueue().rows.find(item => item.issueId === consumer.id)!;
  return { a, store, producer, consumer, link, edit, flag, row, view };
}
afterEach(() => fleet.close());

it("holds new work until agreement, never conflates it with blockers and keeps active claims on revocation", () => {
  const { store, producer, consumer, link, edit, flag, row, view } = setup();
  const other = store.createIssue({ title: "Also uses SDK" });
  link(consumer.id);
  link(other.id);
  expect(view().usedBy).toHaveLength(2);
  expect(row()).toMatchObject({ eligibility: "blocked", reason: expect.stringContaining(producer.identifier) });
  expect(store.blockersOf(consumer.id)).toEqual([]);
  expect(() => store.checkoutIssue(consumer.id, "bot")).toThrow(/contract/i);
  expect(() => store.updateIssue(consumer.id, { status: "in_progress", assignee: "bot" })).toThrow(/contract/i);
  const declared = edit({ action: "set", definition: manual });
  expect(row().eligibility).toBe("blocked");
  const agreed = edit({ action: "agree", expected: declared.version });
  expect(agreed.source?.agreement).toMatchObject({ by: "lee" });
  expect(row().eligibility).toBe("eligible");
  expect(() => edit({ action: "revoke", reason: " " })).toThrow(/reason/i);
  expect(() => edit({ action: "revoke", expected: declared.version, reason: "stale" })).toThrow(/changed/i);
  store.checkoutIssue(other.id, "bot");
  edit({ action: "revoke", reason: "Breaking wire change" });
  flag(false);
  expect(() => edit({ action: "agree" })).toThrow(expect.objectContaining({ code: "feature_off" }));
  expect(row().eligibility).toBe("blocked");
  expect(() => store.checkoutIssue(consumer.id, "sam")).toThrow(/revoked/i);
  expect(store.checkoutIssue(other.id, "bot").checkoutAgent).toBe("bot");
  expect(() => store.checkoutIssue(other.id, "lee", ["in_progress"])).toThrow(/revoked/i);
  expect(() => store.checkoutIssue(other.id, "lee", undefined, { stealIfIdleSeconds: 1 })).toThrow(/revoked/i);
  const notices = () => workspaceAttention(store).filter(item => item.kind === "contract_withdrawn");
  expect(notices()).toMatchObject([{ ref: other.identifier, detail: expect.stringMatching(/lee.*Breaking wire change.*bot/) }]);
  flag(true);
  edit({ action: "agree" });
  expect(notices()).toEqual([]);
  store.updateIssue(producer.id, { status: "cancelled" });
  expect(row().reason).toMatch(/cancelled/);
  expect(notices()).toMatchObject([{ ref: other.identifier, detail: expect.stringContaining("cancelled") }]);
  expect(() => edit({ action: "agree" })).toThrow(/cancelled/);
});

it("reads across repositories by UUID, including reverse usage, and holds when the producer is unavailable", async () => {
  const { a, store, consumer, row, link } = setup();
  const lib = initWorkspace({ global: true, slug: "library" }).store;
  try {
    lib.setSetting("labs.coordination", true, "sam", { via: "settings" });
    const remote = lib.createIssue({ title: "Library" });
    link(consumer.id, remote.identifier);
    expect(sourceView(lib, remote.id).usedBy).toMatchObject([{ identifier: consumer.identifier, workspace: store.slug }]);
    expect(row().eligibility).toBe("blocked");
    editSource(lib, remote.id, { action: "agree", definition: manual }, "lee");
    moveIdentifier(lib.db, remote.id, "LIB-99");
    moveIdentifier(lib.db, lib.createIssue({ title: "Other" }).id, remote.identifier);
    expect(row().eligibility).toBe("eligible");
    const second = store.createIssue({ title: "Still waiting" });
    link(second.id, "LIB-99");
    store.checkoutIssue(second.id, "sam");
    editSource(lib, remote.id, { action: "revoke", reason: "Schema change" }, "lee");
    expect(row().eligibility).toBe("blocked");
    expect(workspaceAttention(store).filter(r => r.kind === "contract_withdrawn")).toMatchObject([
      { ref: second.identifier, detail: expect.stringMatching(/LIB-99.*Schema change/) },
    ]);
    editSource(lib, remote.id, { action: "agree" }, "lee");
    await a.sync();
    const b = fleet.machine("b");
    await b.sync();
    expect(() => b.store.checkoutIssue(consumer.id, "sam")).toThrow(/not on this computer/i);
  } finally { lib.db.close(); }
});

it.each(["local", "remote"] as const)("replicates the whole record and settles competing agreements once for %s", async choice => {
  const { a, producer, consumer, edit, link, row } = setup();
  link(consumer.id);
  edit({ action: "agree", definition: manual });
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  expect(sourceView(b.store, producer.id).source?.agreement?.by).toBe("lee");
  editSource(b.store, producer.id, { action: "revoke", reason: "No API" }, "sam");
  a.use();
  edit({ action: "set", definition: { ...manual, name: "Updated" } });
  await a.sync(); await b.sync(); await a.sync();
  const [conflict] = listConflicts(a.db);
  expect(conflict).toMatchObject({ field: "source" });
  expect(row().eligibility).toBe("blocked");
  expect(() => resolveConflict(a.db, { id: conflict!.id, choice: "custom", value: {} })).toThrow(/source/i);
  resolveConflict(a.db, { id: conflict!.id, choice });
  await a.sync(); await b.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  expect(row().eligibility).toBe(choice === "local" ? "eligible" : "blocked");
  expect(conflict!.localValue).toMatchObject({ definition: { name: "Updated" } });
  for (const machine of [a, b, fresh]) {
    expect(sourceView(machine.store, producer.id).source).toEqual(sourceView(a.store, producer.id).source);
    expect(listConflicts(machine.db)).toEqual([]);
    expect(machine.db.prepare("SELECT 1 FROM sync_field_writes WHERE field='collectionBases'").get()).toBeUndefined();
  }
});

it("validates repo definitions, strips credentials and preserves attribution on edits", () => {
  const { edit, view } = setup();
  const paths = { name: "Schema", kind: "paths", repository: "git@GitHub.com:Team/SDK.git", paths: ["api/**"] };
  for (const path of ["/private/file", "../hidden", "src/../secret", "C:\\secrets", "~/local", ""]) {
    expect(() => edit({ action: "set", definition: { ...paths, paths: [path] } })).toThrow(/source/i);
  }
  const first = edit({ action: "agree", definition: paths });
  expect(first.source?.definition).toEqual({ ...paths, repository: "github.com/team/sdk" });
  const tags = { name: "Release", kind: "tags", repository: "https://token@example.org/Team/Repo.git", pattern: "v*", nextRelease: "v2" };
  edit({ action: "set", definition: tags });
  expect(view().source).toMatchObject({ definition: { ...tags, repository: "example.org/Team/Repo" }, agreement: first.source!.agreement });
});

it("shares agreement writes between CLI and HTTP, rejecting stale and malformed requests", async () => {
  const { a, link, producer, consumer, store } = setup();
  link(consumer.id);
  const cli = (...args: string[]) => runCliAsync([...args, "--ws", store.slug, "--agent", "sam"], { STAPLE_HOME: a.home });
  const ref = producer.identifier;
  const set = await cli("source", "set", ref, "--name", "API", "--kind", "paths", "--repo", "github.com/org/sdk", "--path", "api/**", "--path", "docs/**", "--json");
  expect(set.status, set.stderr).toBe(0);
  const { version, source } = JSON.parse(set.stdout);
  expect(source.definition.paths).toEqual(["api/**", "docs/**"]);
  expect((await cli("contract", "agree", ref)).stdout).toContain("Agreed");
  expect((await cli("source", "show", ref)).stdout).toContain(consumer.identifier);
  expect((await cli("contract", "revoke", ref)).status).not.toBe(0);
  expect((await cli("contract", "revoke", ref, "-m", "Breaking change")).status).toBe(0);
  const ui = startUiServer({ port: 0, hub: true });
  try {
    await once(ui.server, "listening");
    const address = ui.server.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    const base = "http://127.0.0.1:" + address.port + "/api/";
    const headers = { "x-staple-token": ui.token, "content-type": "application/json" };
    const write = async (edit: object) => (await fetch(base + "source", { method: "POST", headers,
      body: JSON.stringify({ ws: store.slug, ref, actor: "lee", edit }) })).json();
    expect((await fetch(base + "source", { headers })).status).toBe(405);
    expect(await write({ action: "agree", expected: version })).toMatchObject({ code: "revision_conflict" });
    expect(await write({ action: "agree", definition: { ...manual, paths: ["x"] } })).toMatchObject({ code: "validation" });
    expect(await write({ action: "agree" })).toMatchObject({ state: "agreed", source: { agreement: { by: "lee" } } });
    expect(await write({ action: "set", definition: manual })).toMatchObject({ source: { definition: manual } });
    expect(await write({ action: "revoke", reason: "No schema" })).toMatchObject({ state: "revoked" });
    const detail = await (await fetch(base + "issue?ws=" + store.slug + "&ref=" + ref, { headers })).json();
    expect(detail).toMatchObject({ producer: { state: "revoked", usedBy: [{ identifier: consumer.identifier }] } });
  } finally { ui.close(); }
}, 30_000);

it("keeps sequential source edits together when a peer edits only the producer title", async () => {
  const { a, producer, edit } = setup();
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  a.use();
  edit({ action: "set", definition: manual });
  edit({ action: "agree" });
  b.use();
  b.store.updateIssue(producer.id, { title: "Changed title" });
  await a.sync(); await b.sync(); await a.sync();
  for (const machine of [a, b]) {
    expect(listConflicts(machine.db)).toEqual([]);
    expect(sourceView(machine.store, producer.id)).toMatchObject({ state: "agreed", title: "Changed title" });
  }
});

it("keeps the latest competing agreement from each device until one choice is made", async () => {
  const { a, producer, edit } = setup();
  edit({ action: "agree", definition: manual });
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  a.use();
  edit({ action: "set", definition: { ...manual, name: "New name" } });
  edit({ action: "revoke", reason: "Changed" });
  b.use();
  editSource(b.store, producer.id, { action: "set", definition: { kind: "outcome", name: "Pull request" } }, "sam");
  await a.sync(); await b.sync(); await a.sync();
  const [proposal] = listConflicts(a.db);
  expect(proposal).toMatchObject({ field: "source", localValue: { revocation: { reason: "Changed" } }, remoteValue: { definition: { name: "Pull request" } } });
  expect(listConflicts(b.db)).toMatchObject([{ id: proposal!.id, remoteValue: { revocation: { reason: "Changed" } } }]);
  resolveConflict(b.db, { id: proposal!.id, choice: "remote" });
  await b.sync(); await a.sync();
  expect(sourceView(a.store, producer.id).state).toBe("revoked");
  expect(sourceView(b.store, producer.id).state).toBe("revoked");
});

it("records an explicit override and names contracts separately in inbox and wait", async () => {
  const { a, store, link, consumer, producer } = setup();
  link(consumer.id);
  const cli = (...args: string[]) => runCliAsync([...args, "--ws", store.slug], { STAPLE_HOME: a.home });
  expect((await cli("inbox")).stdout).toContain("Contract " + producer.identifier);
  const wait = await cli("wait", consumer.identifier, "--timeout", "1", "--json");
  expect(wait.status).not.toBe(0);
  expect(wait.stderr + wait.stdout).toContain("Contract " + producer.identifier);
  store.checkoutIssue(consumer.id, "sam", undefined, { overrideReason: "Prototype" });
  expect(store.listEvents().find(event => event.kind === "contract_overridden")?.payload).toMatchObject({ reason: "Prototype" });
});

it("offers only portable repository names, with no credentials, paths or included config", async () => {
  const { a } = setup();
  const git = (...args: string[]) => execFileSync("git", args, { cwd: a.dir, stdio: "ignore" });
  git("init", "-q");
  git("remote", "add", "origin", "https://user:password@example.org/Specs/API.git");
  git("remote", "add", "clone", "git@github.com:Org/Repo.git");
  git("remote", "add", "private", "/home/person/code");
  git("config", "--file", "extra", "remote.extra.url", "https://example.org/private/repo");
  git("config", "include.path", "../extra");
  expect(await sourceRepositories()).toEqual(["example.org/Specs/API", "github.com/org/repo"]);
});

it("rejects ideas and unreadable source records, and leaves repeated declarations untouched", () => {
  const { store, edit, view, row, producer, link, consumer } = setup();
  expect(() => editSource(store, store.plan().capture({ title: "Next" }, "sam").id,
    { action: "set", definition: manual }, "sam")).toThrow(/idea/i);
  expect(() => edit({ action: "agree" })).toThrow(/declare/i);
  expect(() => edit({ action: "revoke", reason: "No" })).toThrow(/active agreement/i);
  const registered = edit({ action: "set", definition: manual });
  expect(edit({ action: "set", definition: manual })).toEqual(registered);
  expect(() => store.plan().convertTicket(producer.id, "sam")).toThrow(/source/i);
  link(consumer.id);
  store.db.prepare("UPDATE issues SET source = ? WHERE id = ?").run(JSON.stringify({ agreement: { by: "sam" } }), producer.id);
  expect(view().unsupported).toBe(true);
  expect(row().eligibility).toBe("blocked");
  expect(() => edit({ action: "set", definition: manual })).toThrow(/update Staple/);
});
