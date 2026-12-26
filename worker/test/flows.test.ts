import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { foldLog } from "../src/fold.js";
import { FLOW_FOLDED, FLOW_OPS, FLOW_TICKET } from "./flow-fixture.js";
import { REPO, call, envelope, expectError, jsonOf, pushOps, seedRepo } from "./helpers.js";

const ENTITIES = ["flow", "flowVersion", "flowPublication", "flowProposal", "flowStage", "flowRecord"] as const;

let token: string;
beforeEach(async () => { token = await seedRepo(); });

const op = (clientSeq: number, over: object) => envelope({ clientSeq, protocol: 7, baseVersion: null, ...over });
const flowOp = (entity: string, verb = "create") => op(1, { entity, entityId: "x-1", verb, baseVersion: verb === "create" ? null : 1, payload: {} });
const counted = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM ops").first<{ n: number }>())!.n;

async function snapshot(): Promise<Array<{ entity: string; entityId: string; version: number; verb: string; state: Record<string, unknown>; fieldWrites: Record<string, unknown> }>> {
  return (await jsonOf(await call(`/v1/repos/${REPO}/snapshot`, { token, protocol: 7 }))).entities;
}

describe("agent flows are protocol 7", () => {
  it("refuses each flow entity pushed below 7, naming the version that admits it", async () => {
    for (const entity of ENTITIES) {
      const refused = await expectError(await pushOps([{ ...flowOp(entity), protocol: 6 }], { token, protocol: 6 }), "protocol_unsupported", 426);
      expect(refused, entity).toMatchObject({ requiredProtocol: 7, max: 7 });
    }
    expect(await counted()).toBe(0);
  });

  it("serves a protocol-6 device until the log holds a flow, then refuses the page and the fold whole", async () => {
    await pushOps([op(1, { protocol: 6, verb: "create", payload: { identifier: "APP-12", title: "Plain", status: "todo" } })], { token, protocol: 6 });
    for (const path of ["ops", "snapshot"]) expect((await call(`/v1/repos/${REPO}/${path}`, { token, protocol: 6 })).status, path).toBe(200);

    expect((await pushOps([op(2, { entity: "flow", entityId: "x-1", verb: "create", payload: FLOW_FOLDED.flow })], { token, protocol: 7 })).status).toBe(200);
    for (const path of ["ops", "snapshot"]) {
      const refused = await expectError(await call(`/v1/repos/${REPO}/${path}`, { token, protocol: 6 }), "protocol_unsupported", 426);
      expect(refused.requiredProtocol, path).toBe(7);
      expect(JSON.stringify(refused), path).not.toContain("Plain");
      expect((await call(`/v1/repos/${REPO}/${path}`, { token, protocol: 7 })).status, path).toBe(200);
    }
    // Its own work still goes.
    const sent = await pushOps([op(3, { protocol: 6, verb: "update", baseVersion: 1, payload: { title: "Still plain" } })], { token, protocol: 6 });
    expect(sent.status).toBe(200);
  });

  it("admits create and update on a flow and a proposal, and create alone on the rest", async () => {
    for (const entity of ENTITIES) {
      const created = entity === "flow" || entity === "flowProposal" ? "update" : null;
      for (const verb of ["update", "delete", "replace", "renumber"]) {
        const response = await pushOps([flowOp(entity, verb)], { token, protocol: 7 });
        if (verb === created) expect(response.status, `${entity}.${verb}`).toBe(200);
        else await expectError(response, "validation", 400);
      }
    }
    expect(await counted()).toBe(1); // One `opId`, so the second update is the first again.
  });

  it("refuses a version whose id is not the hash of its text, or whose entity id names another", async () => {
    const version = FLOW_FOLDED.flowVersion;
    const entityId = `${version.flowId}/${version.versionId}`;
    for (const bad of [
      { entityId, payload: { ...version, stored: `${version.stored} ` } },
      { entityId: `other/${version.versionId}`, payload: version },
      { entityId, payload: { ...version, stored: undefined } },
    ]) {
      const refused = await expectError(await pushOps([op(1, { entity: "flowVersion", verb: "create", ...bad })], { token, protocol: 7 }), "validation", 400);
      expect(refused.index).toBe(0);
    }
    expect(await counted()).toBe(0);
    expect((await pushOps([op(1, { entity: "flowVersion", verb: "create", entityId, payload: version })], { token, protocol: 7 })).status).toBe(200);
  });

  /** Folded in one step and in as many as the log allows, and by the single-pass fold beside it. */
  for (const step of [FLOW_OPS.length, 1]) {
    it(`folds the shared log to the rows every device holds, ${step} operations at a time`, async () => {
      for (let start = 0; start < FLOW_OPS.length; start += step) {
        const ops = FLOW_OPS.slice(start, start + step).map((each, index) =>
          op(start + index + 1, { ...each, baseVersion: each.verb === "create" ? null : 1 }));
        expect((await pushOps(ops, { token, protocol: 7 })).status).toBe(200);
        if (step === 1) await snapshot();
      }
      const entities = await snapshot();
      for (const entity of ENTITIES) {
        expect(entities.filter((each) => each.entity === entity).map(({ state }) => state), entity).toEqual([FLOW_FOLDED[entity]]);
      }
      const ticket = entities.find(({ entityId }) => entityId === FLOW_TICKET)!;
      expect(ticket.state).toMatchObject(FLOW_FOLDED.ticket);
      // The write that moved the ticket last, for a device that joins to defend.
      expect(ticket.fieldWrites.flowStateVersion).toMatchObject({ opId: `op-${FLOW_OPS.map(({ entityId }) => entityId).lastIndexOf(FLOW_TICKET) + 1}` });
      const flow = entities.find(({ entity }) => entity === "flow")!;
      expect(Object.keys(flow.fieldWrites).sort()).toEqual(["headVersionId", "protected", "updatedAt"]);
      expect(flow.state).not.toHaveProperty("collectionBases");

      const single = await foldLog(env as never, REPO, 1, FLOW_OPS.length);
      expect(entities.map(({ entityId, version, state }) => ({ entityId, version, state })))
        .toEqual(single.entities.map(({ entityId, version, state }) => ({ entityId, version, state })));
    });
  }
});
