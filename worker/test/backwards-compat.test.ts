import { CLIENT_PROTOCOL, WORKER_FOLD_VERSION } from "../../src/core/cloud/protocol.js";
import { coreEnv as env } from "./helpers.js";
import { expect, it } from "vitest";
import { capabilities, PROTOCOL_MAX, PROTOCOL_MIN } from "../src/limits.js";
import { REPO, call, envelope, expectError, jsonOf, seedRepo } from "./helpers.js";

const tiers = ["issue", "registration", "attempt", "attachment", "externalResource", "verdict", "flow"];
const root = `/v1/repos/${REPO}`;

it("keeps every historical protocol available", () => {
  expect(PROTOCOL_MIN).toBe(1);
  expect(PROTOCOL_MAX).toBe(CLIENT_PROTOCOL);
  expect(tiers).toHaveLength(PROTOCOL_MAX);
});

it("advertises only valid release commits in lowercase", () => {
  expect(capabilities(env)).not.toHaveProperty("commit");
  expect(capabilities({ ...env, WORKER_COMMIT: "invalid" })).not.toHaveProperty("commit");
  expect(capabilities({ ...env, WORKER_COMMIT: "A".repeat(40) }).commit).toBe("a".repeat(40));
});

it.each([null, 1, PROTOCOL_MAX, 99])("discovers capabilities before negotiating %s", async protocol => {
  const response = await call("/v1/capabilities", { protocol });
  expect(response.status).toBe(200);
  expect(await jsonOf(response)).toMatchObject({ protocol: { min: 1, max: PROTOCOL_MAX }, foldVersion: WORKER_FOLD_VERSION, members: true, fleet: true });
  expect((await call("/v1/capabilities", { method: "POST", protocol })).status).toBe(400);
});

it.each(tiers.map((entity, i) => ({ entity, protocol: i + 1 })))(
  "connects, syncs and restores $entity at protocol $protocol while fencing older readers and writers",
  async ({ entity, protocol }) => {
    await seedRepo();
    const hub = entity === "registration";
    await env.DB.prepare("UPDATE repos SET vocabulary = ?, backup_enabled = 1").bind(hub ? "hub" : "workspace").run();
    const device = "historical-" + protocol;
    const connected = await call(root + "/connect", {
      method: "POST", token: "enroll_" + REPO, protocol, body: { deviceId: device },
    });
    expect(connected.status).toBe(200);
    const { token } = await jsonOf<{ token: string }>(connected);
    const get = (path: string, version = protocol) => call(root + path, { token, device, protocol: version });
    const post = (path: string, body: unknown, version = protocol) =>
      call(root + path, { token, device, protocol: version, method: "POST", body });
    const push = (version: number) => post("/ops", { protocol: version, deviceId: device, ops: [
      envelope({ protocol: version, entity, deviceId: device, verb: "create", baseVersion: null, payload: { title: entity } }),
    ] }, version);
    async function refused(response: Response) {
      expect(await expectError(response, "protocol_unsupported", 426)).toMatchObject({
        min: 1, max: PROTOCOL_MAX, requiredProtocol: protocol, entity,
      });
    }
    expect((await get(hub ? "/fleet" : "/members", 1)).status).toBe(200);
    for (let older = 1; older < protocol; older++) {
      expect((await get("/ops", older)).status).toBe(200);
      await refused(await push(older));
    }
    expect((await push(protocol)).status).toBe(200);
    expect(await jsonOf(await get("/ops"))).toMatchObject({ protocol, ops: [{ entity }] });
    expect(await jsonOf(await get("/snapshot"))).toMatchObject({ protocol, entities: [{ entity }] });
    const created = await jsonOf<{ backup: { backupId: string } }>(await post("/backups", {}));
    const restore = "/backups/" + created.backup.backupId + "/restore";
    for (let older = 1; older < protocol; older++) {
      await refused(await get("/ops", older));
      await refused(await get("/snapshot", older));
      await refused(await post(restore, { confirm: REPO }, older));
    }
    let restoreId: string | undefined;
    for (let step = 0; step < 10; step++) {
      const response = await post(restore, { confirm: REPO, restoreId });
      expect(response.status).toBe(200);
      const state = await jsonOf<{ done: boolean; restoreId: string }>(response);
      if (state.done) break;
      restoreId = state.restoreId;
    }
    expect(await jsonOf(await get("/snapshot"))).toMatchObject({ epoch: 2, entities: [{ entity, state: { title: entity } }] });
  },
);

it("keeps serving every older protocol what a newer client writes in the vocabulary it knows", async () => {
  const token = await seedRepo();
  const push = (protocol: number, clientSeq: number) => call(root + "/ops", { token, protocol, method: "POST", body: { protocol, deviceId: "device-a",
    ops: [envelope({ protocol, clientSeq, entityId: "issue-" + clientSeq, verb: "create", baseVersion: null, payload: { title: "from " + protocol } })] } });
  expect((await push(PROTOCOL_MAX, 100)).status).toBe(200);
  for (let older = 1; older < PROTOCOL_MAX; older++) {
    expect((await push(older, older)).status).toBe(200);
    for (const path of ["/ops", "/snapshot"]) {
      const response = await call(root + path, { token, protocol: older });
      expect(response.status).toBe(200);
      const body = await jsonOf<{ protocol: number; ops?: unknown[]; entities?: unknown[] }>(response);
      expect(body.protocol).toBe(older);
      expect(body.ops ?? body.entities).toHaveLength(older + 1);
    }
  }
});

// Keep quoted identifiers distinct from SQL keywords and compare names across the entire migration.
function destructive(sql: string) {
  const quoted: string[] = [];
  const code = sql.toLowerCase().replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|`[^`]*`|\[[^\]]*\]/g,
    token => {
      if (token.startsWith("--") || token.startsWith("/*")) return " ";
      quoted.push(token.slice(1, -1));
      return " @" + (quoted.length - 1) + " ";
    });
  const name = (token: string) => token.startsWith("@") ? quoted[Number(token.slice(1))]! : token;
  if (/\bdrop\b|\balter\s+table\b[^;]*\brename\b/.test(code)) return true;
  for (const match of code.matchAll(/\bdelete\s+from\s+(?:[\w@]+\s*\.\s*)?([\w@]+)/g)) {
    if (!["fold_versions", "fold_marks"].includes(name(match[1]!))) return true;
  }
  const created = new Set(Array.from(code.matchAll(/\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?([\w@]+)/g),
    match => name(match[1]!)));
  for (const match of code.matchAll(/\bcreate\s+unique\s+index\b[^;]*?\bon\s+([\w@]+)/g)) {
    if (!created.has(name(match[1]!))) return true;
  }
  return false;
}

it("keeps D1 schema changes additive while old isolates drain", () => {
  expect(env.TEST_MIGRATIONS.length).toBeGreaterThanOrEqual(11);
  for (const { name, queries } of env.TEST_MIGRATIONS) {
    expect(destructive(queries.join(";\n")), name).toBe(false);
  }
  expect(destructive("/* DROP TABLE t */ SELECT 'it''s DROP COLUMN', \"drop\" -- RENAME TO")).toBe(false);
  for (const sql of ["DROP /* old */ TABLE t", "ALTER TABLE t DROP COLUMN x", "ALTER TABLE t RENAME COLUMN x TO y",
    "ALTER TABLE t RENAME TO u", "ALTER TABLE t RENAME x TO y", "DELETE FROM ops;", "DELETE FROM [ops];",
    "CREATE UNIQUE INDEX idx ON ops(actor);", 'CREATE UNIQUE INDEX IF NOT EXISTS "idx" ON "ops"(actor);',
  ]) expect(destructive(sql), sql).toBe(true);
  expect(destructive('CREATE TABLE IF NOT EXISTS "fresh" (id); CREATE UNIQUE INDEX idx ON fresh(id);')).toBe(false);
  expect(destructive("DELETE FROM fold_versions; DELETE FROM fold_marks;")).toBe(false);
});
