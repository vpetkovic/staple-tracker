import { CLIENT_PROTOCOL } from "../../src/core/cloud/protocol.js";
import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { PROTOCOL_MAX, PROTOCOL_MIN } from "../src/limits.js";
import { REPO, call, envelope, expectError, jsonOf, seedRepo } from "./helpers.js";

const tiers = ["issue", "registration", "attempt", "attachment", "externalResource", "verdict"];
const root = `/v1/repos/${REPO}`;

it("keeps every historical protocol available", () => {
  expect(PROTOCOL_MIN).toBe(1);
  expect(PROTOCOL_MAX).toBe(CLIENT_PROTOCOL);
  expect(tiers).toHaveLength(PROTOCOL_MAX);
});

it.each([null, 1, PROTOCOL_MAX, 99])("discovers capabilities before negotiating %s", async protocol => {
  const response = await call("/v1/capabilities", { protocol });
  expect(response.status).toBe(200);
  expect(await jsonOf(response)).toMatchObject({ protocol: { min: 1, max: PROTOCOL_MAX }, members: true, fleet: true });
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

// Keep identifiers as tokens so SQLite's optional COLUMN keyword and quoted names are covered.
function destructive(sql: string) {
  const code = sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|`[^`]*`|\[[^\]]*\]/g,
    token => token.startsWith("--") || token.startsWith("/*") ? " " : " identifier ");
  return /\bDROP\b|\bALTER\s+TABLE\b[^;]*\bRENAME\b/i.test(code);
}

it("keeps D1 schema changes additive while old isolates drain", () => {
  expect(env.TEST_MIGRATIONS.length).toBeGreaterThan(0);
  for (const { name, queries } of env.TEST_MIGRATIONS) {
    for (const sql of queries) expect(destructive(sql), name + ": " + sql).toBe(false);
  }
  expect(destructive("/* DROP TABLE t */ SELECT 'it''s DROP COLUMN', \"drop\" -- RENAME TO")).toBe(false);
  for (const sql of ["DROP /* old */ TABLE t", "ALTER TABLE t DROP COLUMN x", "ALTER TABLE t RENAME COLUMN x TO y",
    "ALTER TABLE t RENAME TO u", "ALTER TABLE t RENAME x TO y"]) expect(destructive(sql)).toBe(true);
});
