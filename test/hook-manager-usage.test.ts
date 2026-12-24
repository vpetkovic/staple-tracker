import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { initWorkspace } from "../src/core/workspace.js";
import { recordAgentTurn } from "../src/core/telemetry/agent-turns.js";
import { setBudgetCapture } from "../src/core/telemetry/budget-config.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { removeDir, tempDir } from "./fixtures/characterize-support.js";

let root: string;
let userHome: string;
let home: string;
let ui: UiHandle;
let origin: string;
let issueRef: string;
const saved: Record<string, string | undefined> = {};

async function api(path: string, body?: unknown) {
  const res = await fetch(`${origin}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "x-staple-token": ui.token, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

beforeAll(async () => {
  root = tempDir("hook-manager-usage");
  userHome = join(root, "user");
  home = join(userHome, ".staple");
  mkdirSync(home, { recursive: true });
  for (const key of ["HOME", "STAPLE_HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "COPILOT_HOME", "ANTIGRAVITY_GEMINI_DIR", "GEMINI_DIR", "GEMINI_HOME"]) {
    saved[key] = process.env[key];
  }
  process.env.HOME = userHome;
  process.env.STAPLE_HOME = home;
  process.env.CLAUDE_CONFIG_DIR = "";
  process.env.CODEX_HOME = "";
  process.env.COPILOT_HOME = "";
  process.env.ANTIGRAVITY_GEMINI_DIR = "";
  process.env.GEMINI_DIR = "";
  process.env.GEMINI_HOME = "";

  const ws = initWorkspace({ dir: join(root, "repo"), slug: "demo" });
  const created = ws.store.createIssue({ title: "POC task" });
  issueRef = created.identifier;
  ws.store.checkoutIssue(issueRef, "builder", undefined, { attempt: { harness: "antigravity", model: "gemini-4-neon" } });
  ws.store.db.close();

  ui = startUiServer({ port: 0, hub: false, db: join(root, "repo", ".staple", "staple.db") });
  await once(ui.server, "listening");
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
});

afterAll(() => {
  ui?.close();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  removeDir(root);
});

beforeEach(() => {
  setBudgetCapture(home, true);
});

describe("/api/hooks management and /api/usage", () => {
  it("plans, installs, switches mode, and removes a managed user hook through consent tickets", async () => {
    const agyDir = join(userHome, ".gemini", "config");
    mkdirSync(agyDir, { recursive: true });

    const initial = await api("/api/hooks");
    expect(initial.status).toBe(200);
    const agy = initial.body.hooks.find((h: any) => h.provider === "antigravity");
    expect(agy).toMatchObject({ detected: true, configured: false, state: "absent", availableModes: ["observe", "assist", "autopilot"], pairing: true });

    // Plan install (writes nothing)
    const planned = await api("/api/hooks/plan", { provider: "antigravity", action: "install", mode: "observe" });
    expect(planned.status, JSON.stringify(planned.body)).toBe(200);
    expect(planned.body.plan.action).toBe("install");
    expect(planned.body.consent.id).toBeTruthy();
    expect(existsSync(join(agyDir, "hooks.json"))).toBe(false);

    // Apply install
    const applied = await api("/api/hooks/apply", { consent: planned.body.consent.id, digest: planned.body.consent.digest });
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    expect(applied.body.applied).toBe("install");
    expect(applied.body.row).toMatchObject({ provider: "antigravity", configured: true, managed: true, mode: "observe" });
    expect(existsSync(join(agyDir, "hooks.json"))).toBe(true);

    // Plan & apply mode switch to managed autopilot
    const modePlan = await api("/api/hooks/plan", { provider: "antigravity", action: "mode", mode: "autopilot" });
    expect(modePlan.status).toBe(200);
    expect(modePlan.body.plan.warnings.join(" ")).toContain("Autopilot");
    const modeApplied = await api("/api/hooks/apply", { consent: modePlan.body.consent.id, digest: modePlan.body.consent.digest });
    expect(modeApplied.status).toBe(200);
    expect(modeApplied.body.row).toMatchObject({ provider: "antigravity", mode: "autopilot", managed: true });
    expect(readFileSync(join(agyDir, "hooks.json"), "utf8")).toContain("--autopilot ");

    // Refuses apply if settings file changed after plan was shown
    const rmPlan = await api("/api/hooks/plan", { provider: "antigravity", action: "remove" });
    expect(rmPlan.status).toBe(200);
    writeFileSync(join(agyDir, "hooks.json"), `${readFileSync(join(agyDir, "hooks.json"), "utf8")}\n`);
    const stale = await api("/api/hooks/apply", { consent: rmPlan.body.consent.id, digest: rmPlan.body.consent.digest });
    expect(stale.status).toBe(409);

    // Fresh remove plan succeeds
    const rmPlan2 = await api("/api/hooks/plan", { provider: "antigravity", action: "remove" });
    const removed = await api("/api/hooks/apply", { consent: rmPlan2.body.consent.id, digest: rmPlan2.body.consent.digest });
    expect(removed.status).toBe(200);
    expect(removed.body.row).toMatchObject({ provider: "antigravity", configured: false, state: "absent" });
  });

  it("GET /api/usage reports multi-agent activity, active tickets, and 7-day series without Claude/Codex bindings", async () => {
    const now = new Date().toISOString();
    recordAgentTurn(home, {
      harness: "antigravity",
      sessionRef: "abcdef0123456789",
      source: "hook",
      endedAt: now,
      model: "gemini-4-neon",
    });

    const res = await api("/api/usage");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.capture).toBe(true);
    expect(res.body.planLimits).toBeNull();
    expect(res.body.series).toHaveLength(7);
    const agy = res.body.agents.find((a: any) => a.harness === "antigravity");
    expect(agy).toMatchObject({
      label: "Antigravity",
      turnsToday: 1,
      turns7d: 1,
      sessions7d: 1,
      tokens: null,
    });
    expect(agy.models).toContain("gemini-4-neon");
    expect(agy.activeTickets).toEqual([{ ref: issueRef, title: "POC task", workspace: "demo" }]);
  });
});
