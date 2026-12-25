import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { REPO, call, envelope, expectError, jsonOf, pushOps, seedRepo } from "./helpers.js";

let token: string;
beforeEach(async () => { token = await seedRepo(); });

const verdict = (clientSeq: number, entityId: string, verb = "create", payload: Record<string, unknown> = {}) => envelope({
  clientSeq, protocol: 6, entity: "verdict", entityId, verb, baseVersion: verb === "create" ? null : 1,
  payload: {
    consumerIssueId: "consumer-1", sourceRepositoryId: "repo-fds", sourceIssueId: "source-41", sourceIdentifier: "FDS-41",
    kind: "verify", commit: "a".repeat(40), digest: null, number: 2, tag: null, evidence: ["https://ci.example/run/1"],
    reason: null, followUpIssueId: null, supersedes: null, actor: "a", at: "2026-12-20T10:00:00.000Z", expiresAt: null, assumed: false,
    ...payload,
  },
});

describe("source verdicts are protocol 6", () => {
  it("refuses a verdict pushed below 6, naming the version that admits it", async () => {
    const refused = await expectError(await pushOps([{ ...verdict(1, "v-1"), protocol: 5 }], { token, protocol: 5 }), "protocol_unsupported", 426);
    expect(refused).toMatchObject({ requiredProtocol: 6, max: 7 });
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM ops").first<{ n: number }>();
    expect(count!.n).toBe(0);
  });

  it("refuses a page or a fold holding one to a protocol-5 device, and serves a protocol-6 device", async () => {
    expect((await pushOps([verdict(1, "v-1")], { token, protocol: 6 })).status).toBe(200);
    const page = await expectError(await call(`/v1/repos/${REPO}/ops`, { token, protocol: 5 }), "protocol_unsupported", 426);
    expect(page).toMatchObject({ requiredProtocol: 6, entity: "verdict" });
    const fold = await expectError(await call(`/v1/repos/${REPO}/snapshot`, { token, protocol: 5 }), "protocol_unsupported", 426);
    expect(fold.requiredProtocol).toBe(6);
    expect((await call(`/v1/repos/${REPO}/ops`, { token, protocol: 6 })).status).toBe(200);
  });

  it("admits create alone: a verdict is immutable once written", async () => {
    for (const verb of ["update", "delete", "replace", "renumber"]) {
      await expectError(await pushOps([verdict(1, "v-1", verb)], { token, protocol: 6 }), "validation", 400);
    }
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM ops").first<{ n: number }>();
    expect(count!.n).toBe(0);
  });

  it("folds two devices' verdicts on different sources side by side", async () => {
    await pushOps([
      verdict(1, "v-a", "create", { sourceIssueId: "source-41", sourceIdentifier: "FDS-41", actor: "a" }),
      verdict(2, "v-b", "create", { sourceIssueId: "source-42", sourceIdentifier: "FDS-42", actor: "b" }),
    ], { token, protocol: 6 });
    const body = await jsonOf(await call(`/v1/repos/${REPO}/snapshot`, { token, protocol: 6 }));
    const verdicts = body.entities.filter((entity: { entity: string }) => entity.entity === "verdict");
    expect(verdicts.map((entity: { entityId: string; state: { sourceIdentifier: string } }) => [entity.entityId, entity.state.sourceIdentifier]).sort())
      .toEqual([["v-a", "FDS-41"], ["v-b", "FDS-42"]]);
  });
});
