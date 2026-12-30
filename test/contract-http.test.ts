/**
 * H10 — HTTP (local UI server) contract goldens.
 *
 * The UI server is the third machine surface: the page consumes it, and so does
 * anything that curls the loopback API with the token. What is pinned here is
 * the status/body pair for every error class this surface can produce, checked
 * against the ONE canonical table in fixtures/error-contract.ts, plus the
 * `message` + legacy `error` duplication the page still depends on.
 *
 * The suite also pins, as an explicit golden, WHICH logical errors this surface
 * cannot produce — the API has no unattributed write and no paginated route —
 * so widening it later is a deliberate diff rather than a silent change. That
 * list has shrunk twice: U2's doc_restore made revision_conflict projectable,
 * and U5's create made duplicate projectable.
 *
 * Runs in-process on port 0 with the token startUiServer() hands back.
 */
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import {
  CONTRACT_AGENT,
  ISO,
  REPO_ROOT,
  SECONDS,
  UUID,
  claimGolden,
  openAttemptsGolden,
  noOrchestrationGolden,
  timingGolden,
  leafBucketsGolden,
  commentGolden,
  issueGolden,
  normalize,
  runCliAsync,
} from "./fixtures/contract-support.js";
import { ERROR_CONTRACT, httpStatusFor, tripleOf, type ErrorTriple } from "./fixtures/error-contract.js";
import { asForeignPage } from "./fixtures/foreign-page.js";

const WS = "contract";

let home: string;
let ui: UiHandle;
let origin: string;
let token: string;

async function cli(...args: string[]) {
  return await runCliAsync(args, { STAPLE_HOME: home, STAPLE_AGENT: CONTRACT_AGENT });
}

function get(path: string): Promise<Response> {
  return fetch(`${origin}${path}`, { headers: { "x-staple-token": token } });
}

function post(body: Record<string, unknown>, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${origin}/api/action`, {
    method: "POST",
    headers: asForeignPage({ "content-type": "application/json", "x-staple-token": token, ...headers }, origin),
    body: JSON.stringify(body),
  });
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-contract-http-"));
  // startUiServer resolves the workspace through the hub, which reads STAPLE_HOME
  // from this process — so it has to be set here, not only in the CLI child env.
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";

  expect((await cli("init", "--global", WS)).status).toBe(0);
  expect((await cli("new", "Contract root task", "--ws", WS)).status).toBe(0);
  expect((await cli("start", "CON-3", "--agent", CONTRACT_AGENT, "--ws", WS)).status).toBe(0);
  expect((await cli("comment", "CON-3", "contract comment", "--ws", WS)).status).toBe(0);

  // CON-4 carries a document, so the revision_conflict projection has something to
  // conflict with. It has to be a different issue from CON-3: the "not_found
  // (document revision)" case above depends on CON-3 having no `plan`.
  expect((await cli("new", "Contract documented task", "--ws", WS)).status).toBe(0);
  const docFile = join(home, "plan.md");
  writeFileSync(docFile, "# plan\n\nrevision one\n");
  expect((await cli("doc", "CON-4", "plan", "--put", docFile, "--summary", "first", "--ws", WS)).status).toBe(0);

  ui = startUiServer({ port: 0, hub: false, ws: WS });
  await once(ui.server, "listening");
  token = ui.token;
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(() => {
  ui?.close();
  rmSync(home, { recursive: true, force: true });
});

// -------------------------------------------------------- error projection

interface HttpErrorCase {
  label: string;
  send: () => Promise<Response>;
  expected: ErrorTriple;
}

const CASES: HttpErrorCase[] = [
  {
    label: "checkout conflict",
    // The UI actor defaults to "ui", so this is a different agent claiming a held task.
    send: () => post({ type: "checkout", ref: "CON-3" }),
    expected: ERROR_CONTRACT.checkoutConflict(CONTRACT_AGENT),
  },
  {
    label: "not_found (issue)",
    send: () => get("/api/issue?ref=CON-999"),
    expected: ERROR_CONTRACT.notFound(),
  },
  {
    label: "not_found (document revision)",
    send: () => get("/api/document?ref=CON-3&key=plan"),
    expected: ERROR_CONTRACT.notFound(),
  },
  {
    label: "validation (unknown action)",
    send: () => post({ type: "definitely-not-an-action", ref: "CON-3" }),
    expected: { code: "validation", retryable: false },
  },
  {
    // U2 gave this surface a document write (doc_restore), so revision_conflict —
    // the one retryable code in the canonical table — is now projectable over HTTP.
    // It was previously listed as a structural gap; see the gap golden below.
    label: "revision_conflict (restore from a stale base)",
    send: () => post({ type: "doc_restore", ref: "CON-4", key: "plan", revision: 1, baseRevision: 99 }),
    expected: ERROR_CONTRACT.revisionConflict(1),
  },
  {
    // U5 gave this surface a create action, so `duplicate` — the normalized-title
    // guard on an open sibling — is projectable over HTTP for the first time. It
    // was listed as a structural gap ("no create route"); see the gap golden below.
    //
    // CON-3 is in_progress (open) with no parent, so a second root task with the
    // same title collides with it. This case is safe to run repeatedly because it
    // never succeeds: the guard fires before any row is written.
    label: "duplicate (create re-using an open title)",
    send: () => post({ type: "create", title: "Contract root task" }),
    expected: ERROR_CONTRACT.duplicate("CON-3"),
  },
];

describe("error envelopes (HTTP projection)", () => {
  it.each(CASES)("$label projects the canonical triple", async ({ send, expected }) => {
    const response = await send();
    const body = (await response.json()) as Record<string, unknown>;
    expect(tripleOf(body)).toEqual(expected);
  });

  it.each(CASES)("$label uses the status this code maps to", async ({ send, expected }) => {
    const response = await send();
    expect(response.status).toBe(httpStatusFor(expected.code));
  });

  it.each(CASES)("$label carries message AND the legacy error key, identically", async ({ send }) => {
    const body = (await (await send()).json()) as Record<string, unknown>;
    expect(typeof body.message).toBe("string");
    expect((body.message as string).length).toBeGreaterThan(0);
    // `error` predates `message` and the page still reads it; keeping them equal
    // is the contract, not an accident.
    expect(body.error).toBe(body.message);
  });

  it("every error body is JSON with a charset", async () => {
    for (const testCase of CASES) {
      const response = await testCase.send();
      expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    }
  });

  /**
   * KNOWN — validation maps to 409 here. 409 Conflict is the wrong status for a
   * malformed request (400 would be right), but it is what the page and every
   * existing caller branch on today, so it is pinned rather than fixed.
   */
  it("KNOWN: validation is projected as 409, not 400", async () => {
    const response = await post({ type: "definitely-not-an-action", ref: "CON-3" });
    expect(response.status).toBe(409);
  });
});

// ------------------------------------------------- transport-level denials

describe("transport denials keep the envelope shape", () => {
  const denials = [
    {
      label: "401 without a token",
      status: 401,
      code: "unauthorized",
      send: () => fetch(`${origin}/api/bootstrap`),
    },
    {
      label: "405 with the wrong method",
      status: 405,
      code: "method_not_allowed",
      send: () =>
        fetch(`${origin}/api/bootstrap`, { method: "POST", headers: { "x-staple-token": token } }),
    },
    {
      label: "403 from a cross-origin POST",
      status: 403,
      code: "forbidden",
      /**
       * The one denial with a `detail`: `{reason: "cross_origin"}`, so the page can tell a
       * write refused for its origin (a phone on the tailnet) from a dead token.
       * `test/budget-bindings-http.test.ts` and `settings/telemetry-e2e.test.tsx` pin it.
       */
      detail: { reason: "cross_origin" },
      send: () => post({ type: "checkout", ref: "CON-3" }, { origin: "http://evil.example" }),
    },
  ];

  it.each(denials)("$label answers {error, message, code, retryable}", async ({ status, code, send, ...rest }) => {
    const detail = "detail" in rest ? rest.detail : undefined;
    const response = await send();
    expect(response.status).toBe(status);
    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(detail === undefined ? ["code", "error", "message", "retryable"] : ["code", "detail", "error", "message", "retryable"]);
    expect(body.detail).toEqual(detail);
    expect(body.code).toBe(code);
    expect(body.retryable).toBe(false);
    expect(body.error).toBe(body.message);
  });

  /**
   * KNOWN — the route-miss 404 is the one response that is NOT an envelope: it
   * answers {error: "not found"} with no code, message, or retryable. A client
   * that reads `code` gets undefined here and nowhere else.
   */
  it("KNOWN: an unknown /api path answers a bare {error} with no code", async () => {
    const response = await get("/api/does-not-exist");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not found" });
  });
});

// ------------------------------------------------------------ success shape

describe("read shapes", () => {
  it("/api/issue returns the get_task context plus workspace and session status", async () => {
    const body = normalize(await (await get("/api/issue?ref=CON-3")).json(), [home]);
    expect(body).toEqual({
      workspace: WS,
      agentSession: { ref: "CON-3", state: "unreported", assist: null, checkpoint: "missing", provider: null, model: null, code: null, reminders: false, seen: null, usage: null },
      externalLinks: [],
      // The branch the work lives on (`staple branch`); none recorded and no pointer comment.
      branch: null,
      issue: issueGolden({
        identifier: "CON-3",
        title: "Contract root task",
        status: "in_progress",
        statusVersion: 1,
        assignee: CONTRACT_AGENT,
        checkoutAgent: CONTRACT_AGENT,
        checkoutAt: ISO,
        startedAt: ISO,
      }),
      ancestors: [],
      children: [],
      blockedBy: [],
      blocks: [],
      // Not filed for a finding, and none filed against it.
      foundIn: null,
      findings: [],
      // Not scaffolded from an idea, not an idea, and it sparked none: the same as get_task.
      scaffoldedFrom: null,
      sparkedBy: null,
      sparked: [],
      // KNOWN: authorType is "user" because the fixture comment was posted by the
      // CLI, which hardcodes "user" (src/cli.ts case "comment"), while MCP
      // add_comment defaults to "agent". Same store call, different default per
      // surface — pinned here and in contract-cli.test.ts, not fixed.
      comments: [commentGolden({ body: "contract comment", authorType: "user" })],
      documents: [],
      // File metadata, from the store method get_task spreads too. CON-3 has none.
      attachments: [],
      // The instructions that reach it, from the same store expression. None here.
      instructions: [],
      crossBlockers: [],
      // C1: claim liveness rides with the issue, matching MCP get_task.
      claim: claimGolden(),
      // STA-143: and so does the gate pair, for the same reason — this route is
      // get_task's context plus a workspace slug, and it must not diverge by a
      // field.
      gate: null,
      queuedBy: null,
      /**
       * STA-144: and `childrenQueued`, which is where this route DOES diverge from
       * get_task — deliberately, and it is the second such field after `workspace`.
       *
       * It is the reviewer's checklist. STA-154 changed its SHAPE from a map of
       * direct children to a flat pre-ordered LIST of the open descendants the gate
       * still holds, each with a depth, because approving a parent releases its
       * subtree and a map of direct children cannot show a subtree. An agent has no
       * checklist to draw and `/api/agent-context` is pinned byte-for-byte against
       * get_task, so this is a UI affordance and it stays on the UI's own route — the
       * same line `deps` draws on `/api/issues`. `[]` here because CON-3 has no gate.
       */
      childrenQueued: [],
      // STA-81/STA-90: so does the timing pair. CON-3 here is in_progress with
      // no children in this fixture, so it is a LEAF — its own interval IS the
      // headline, and `countedThrough` names where that open interval was
      // counted through (the holder's last activity, never `now`).
      timing: timingGolden({
        ownActiveSeconds: SECONDS,
        activeSeconds: SECONDS,
        countedThrough: ISO,
        // Checked out, so a worker attempt measures its work, and the partition has a span.
        workSeconds: SECONDS,
        ownWorkSeconds: SECONDS,
        leadSeconds: SECONDS,
        wall: { startAt: ISO, endAt: null, through: ISO, seconds: SECONDS, buckets: leafBucketsGolden() },
        quality: { work: { state: "timing-floor", inputs: [], reasons: ["timing_floor"], coverage: null, missingInputs: [] }, wall: { state: "exact", inputs: [], reasons: [] } },
        missing: { orchestrationSeconds: "no_orchestrator_attempt" },
      }),
      childrenTiming: {},
      // Execution attempts, from the store method get_task spreads too.
      attempts: openAttemptsGolden("CON-3"),
      orchestration: noOrchestrationGolden(),
      // The certified plan, from the store method get_task spreads too: null for a leaf.
      planSummary: null,
      // Milestone membership, UI-only like childrenQueued: CON-3 belongs to no milestone
      // and is not one, so both are null.
      milestone: null,
      milestonePlan: null,
      // Plan detail, UI-only: CON-3 is neither a plan record nor a horizon, so both are null.
      planRecord: null,
      horizonPlan: null,
      // STA-797, UI-only: where it stands against its sources. CON-3 has no contract, no
      // checkpoint and no coordinated milestone, so no strip, and no verdicts on record.
      readiness: null,
      verifications: [],
    });
  });

  it("/api/bootstrap reports the mode and the workspaces it serves", async () => {
    expect(await (await get("/api/bootstrap")).json()).toEqual({
      mode: "workspace",
      features: { [WS]: { planning: true } },
      // Every experiment's effective value, off on a fresh computer (fixtures in labs-surfaces.test.ts).
      labs: { computer: { unifiedWorkflow: false, pages: false }, workspaces: { [WS]: { coordination: false, retraction: false } } },
      startupWorkspace: "last",
      navigation: "",
      workspaces: [{ slug: WS, prefix: "CON" }],
      writeOrigins: [origin, origin.replace("127.0.0.1", "localhost")],
      host: { name: hostname(), remote: false },
      // A single-workspace server serves one database whatever the list says.
      registryVersion: null,
      allWorkspaces: null,
    });
  });

  it("/api/poll returns an opaque change fingerprint and runtime handshake", async () => {
    const body = (await (await get("/api/poll")).json()) as { fingerprint: string };
    // Single-workspace: no registryVersion (an all-workspaces server adds it).
    expect(Object.keys(body)).toEqual(["fingerprint", "runtime"]);
    expect(body).toMatchObject({ runtime: { version: expect.any(String), channel: expect.any(String),
      state: expect.any(String), restartAnnounced: null } });
    expect(typeof body.fingerprint).toBe("string");
  });
});

// --------------------------------------------------- known surface gaps

describe("KNOWN: logical errors this surface cannot project", () => {
  /**
   * One golden for the whole gap list. The HTTP API is deliberately narrower
   * than MCP — it exists to drive one page — so two canonical errors have no
   * route that can raise them. Adding a paginated list, or letting a write go
   * unattributed, must change THIS list, which is the review moment.
   */
  it("pins the exact API surface, read out of the server source", () => {
    // GOLDEN, moved by setting workspaces up from the page: nine additions, the folder
    // browser, the inventory, inspect/add/locate and Find in a folder's four routes.
    // GOLDEN, moved by S18 (STA-279): 52 -> 53. One addition, `/api/hub/backup`
    // — the first route whose subject is the hub itself rather than a workspace.
    // GOLDEN, moved by STA-289: 58 -> 69. Eleven additions, the hub registry leg
    // under `/api/hub/registry/`; see the block beside them below.
    // GOLDEN, moved by S22 (STA-283): 57 -> 58. One addition, `/api/hub/consent`
    // — the hub's own publish consent, which is a route rather than a fourth key
    // on the two that exist because those are keyed by a repository id.
    // GOLDEN, moved again by S18 (STA-279), closing its last acceptance
    // criterion: 53 -> 57. Four additions, the HUB-WIDE VERBS —
    // `/api/hub/connect/preview`, `/api/hub/connect`, `/api/hub/sync` and
    // `/api/hub/disconnect`. See the block beside them below for why they are
    // four routes and not a flag on the five `/api/cloud/workspace/*` ones.
    // GOLDEN, moved by S16 (STA-275): 45 -> 46. The addition is
    // `/api/cloud/workspaces`; see the comment beside it below.
    // GOLDEN, moved by S17/S19/S21 (STA-278, STA-280, STA-282): 46 -> 52. Six
    // additions: the five `/api/cloud/workspace/*` per-row routes and
    // `/api/hub/unregister`. Both comments beside them explain why they could not
    // be a `ws` parameter on the routes that already existed — the short version
    // is that `handleFor` ignores a slug in single-workspace mode, which would
    // make a per-row press act on the wrong workspace.
    // Derived, not restated: adding a route to src/ui/server.ts changes this
    // list and fails here, which is the review moment. U5's create and update
    // are branches inside POST /api/action rather than routes of their own,
    // which is why this list did not move for them.
    //
    // O7b (STA-141) MOVED IT, and moved the sentence above with it: /api/action
    // is no longer the only path that accepts a write. `/api/settings` is the
    // one route that reads AND writes — GET lists the workspace vocabulary,
    // POST applies an ordered op batch — because the two are the same resource
    // and a second path for the write half would have been a second name for it.
    // The gate now pins a LIST of methods per path rather than a single one, and
    // `test/ui-settings.test.ts` asserts that every other route kept exactly the
    // pin it had (bootstrap GET-only, action POST-only).
    // R3b (STA-172) added the `/api/milestone/*` family, the gate routes' shape:
    // a `switch` over literal paths under one `startsWith`. The pattern admits a
    // slash and a `case` so those literals — and the three gate routes that were
    // invisible to the old pattern — are derived too rather than hidden behind
    // the family.
    //
    // R5d (STA-184) added `/api/glyph/sanitize`, a POST that WRITES NOTHING: it
    // runs core's SVG sanitiser over the body so the picker can store the
    // canonical document and never the raw one. `test/ui-glyph-sanitize.test.ts`
    // pins it.
    const source = ["server.ts", "pages-routes.ts"].map(file => readFileSync(join(REPO_ROOT, "src/ui", file), "utf8")).join("\n");
    // R2c (STA-168) added a third way to spell a route: `/api/queue/*`'s verbs
    // live in a `Record<path, QueueVerb>` so the path -> verb mapping is stated
    // once rather than in a `switch` the method gate would then have to repeat.
    // The pattern learns that spelling rather than the queue restating its
    // routes here — derived, still, which is the whole point of this golden.
    const routes = [
      ...new Set(
        [...source.matchAll(/(?:url\.pathname === |case )"(\/api\/[a-z/-]+)"|"(\/api\/[a-z/-]+)": "/g)].map(
          (m) => (m[1] ?? m[2])!,
        ),
      ),
    ];
    expect(routes.sort()).toEqual([
      "/api/action",
      "/api/agent-context",
      /**
       * The Analytics page (`src/core/analytics/contract.ts`): the metrics read, GET-only.
       * `test/analytics-http.test.ts` pins it against the core read.
       */
      "/api/analytics",
      "/api/analytics/account-mappings",
      // The cost model (GET reads, POST writes to its home) and the ROI reads; `test/analytics-http.test.ts`.
      "/api/analytics/cost-model",
      "/api/analytics/flows",
      "/api/analytics/flows/tickets",
      "/api/analytics/roi",
      "/api/analytics/roi/tickets",
      // Annual Wrapped year-in-review reads (GET-only); `test/analytics-wrapped-http.test.ts`.
      "/api/analytics/wrapped",
      "/api/analytics/wrapped/years",
      // The attention list (core/attention.ts): the read, notice dismissal and pickup hold resolution.
      "/api/attention",
      "/api/attention/dismiss",
      "/api/attention/resolve-hold",
      /**
       * One action over the Tasks tree's selection (src/ui/batch-actions.ts): POST-only, each
       * row written with its single-row operation. `test/ui-batch-actions.test.ts` pins it.
       */
      "/api/batch",
      "/api/bootstrap",
      // `staple budget` / MCP `get_budget`: GET-only, a read of this machine's hub, no `ws`.
      "/api/budget",
      /**
       * Budget capture and source bindings, the web Settings' "Usage & budget":
       * `staple budget bindings|bind|unbind|capture`, one store method each. The GET is
       * the read; the three POSTs are named in `BUDGET_CONFIG_WRITES`, POST-only and
       * skipped by the post-write sync trigger (config.json is machine-local).
       * `test/budget-bindings-http.test.ts` pins their parity with the CLI.
       */
      "/api/budget/bindings",
      "/api/budget/bindings/bind",
      "/api/budget/bindings/unbind",
      "/api/budget/capture",
      /**
       * Automatic budget collection, machine-local. The GET is the status
       * read; the four POSTs are named in `BUDGET_COLLECTION_WRITES`, which the method
       * gate pins as POST-only and the post-write sync trigger skips (collection makes
       * no network call). setup and unsetup need `consent: true` in the body.
       * `test/budget-collection-http.test.ts` pins them.
       */
      "/api/budget/collection",
      "/api/budget/collection/collect",
      "/api/budget/collection/plan",
      /**
       * The Usage page's Refresh: `collectBudgetNow`, what `staple budget collect` runs
       * (the passive scan, then one live poll when it is on). POST, input-free, skipped by
       * the sync trigger, and THE ONE WRITE EXEMPT FROM THE ORIGIN CHECK, so the phone on
       * the tailnet can press it. `test/budget-refresh-http.test.ts` pins that exemption
       * and that every other write still refuses a foreign Origin.
       */
      "/api/budget/collection/refresh",
      "/api/budget/collection/setup",
      "/api/budget/collection/unsetup",
      /**
       * `staple budget forget` / MCP `forget_budget_samples`: POST-only, machine-local,
       * never arms the sync trigger. `{ ids }` previews and `confirm: true` removes.
       * `test/budget-forget.test.ts` pins it.
       */
      "/api/budget/forget",
      /**
       * Live polling (`staple budget live on|off`, a network consent of its own): the
       * POST is named in `BUDGET_CONFIG_WRITES` beside capture; the GET reads config.json
       * and the poll state file and asks nobody. `test/budget-refresh-http.test.ts` pins both.
       */
      "/api/budget/live",
      "/api/budget/polling",
      /**
       * CLIProxyAPI hubs: the GET reads config.json, whether each key file exists and the
       * poll state file (never a key); the four POSTs are named in `BUDGET_PROXY_WRITES`,
       * Origin-checked, machine-local and never arm the sync trigger. `save` and `delete`
       * write config.json and the hub's key file; `test` and `refresh` ask the hub the
       * operator saved or typed. `test/cliproxy-usage.test.ts` pins them.
       */
      "/api/budget/proxies",
      "/api/budget/proxies/delete",
      "/api/budget/proxies/refresh",
      "/api/budget/proxies/save",
      "/api/budget/proxies/test",
      // `staple calibrate` / MCP `calibration_cohorts`: GET-only, a read.
      "/api/calibration",
      /**
       * STA-71. GET-only, read-only, and network-free: it renders whether THIS
       * MACHINE has connected the repository, from local files, so the page can
       * say "not connected" as static text rather than probing. It carries no
       * `refresh` parameter on purpose — a polled UI against a refreshing status
       * endpoint is a heartbeat to Cloudflare arrived at by accident.
       * `test/cloud-ui-status.test.ts` pins it, including under network spies.
       */
      /**
       * The conflict pair. `/api/cloud/conflicts` is a GET and a local read of
       * one table — available in every cloud state including disconnected,
       * because a repository that has synced and then been disconnected still
       * holds its unsettled decisions and hiding them would make them invisible
       * for as long as the credential was gone.
       *
       * `/api/cloud/conflicts/resolve` is the POST, and it is named in the
       * method gate individually rather than by prefix: a `/api/cloud/` family
       * rule would have made the two reads above cross-origin-writable, which is
       * the same trap `/api/queue`'s verbs are spelled out to avoid.
       * `test/conflict-surfaces.test.ts` pins both, against the CLI and MCP
       * projections of the same record.
       */
      "/api/cloud/conflicts",
      "/api/cloud/conflicts/resolve",
      /**
       * S13 (STA-258) — the cloud MUTATIONS, and the largest single addition
       * this golden has taken. Read the shape before the list.
       *
       * `connect` is TWO routes and that is the design, not a decomposition.
       * `/api/cloud/connect/preview` is the only route on this server that
       * accepts an endpoint; it builds the preview (locally — `preview.ts`
       * cannot import `client.ts`) and returns it beside a single-use consent
       * ticket minted from it. `/api/cloud/connect` then takes the TICKET, and
       * has no endpoint field and no repository field at all.
       *
       * So the endpoint travels in one direction only: out, in a preview
       * response, and never back in a connect request. A client therefore cannot
       * reach a service without having first been handed the description of it,
       * and that is a property of these two route shapes rather than of any
       * client's diligence — the same kind of guarantee the CLI gets from the
       * import graph. Collapsing them into one route that took an endpoint would
       * destroy it at the last surface, which is the review this golden exists
       * to force. See `src/core/cloud/consent.ts`.
       *
       * `/api/cloud/consent` writes the two later consents ONE AT A TIME, into
       * the staple home and never into the workspace database — the workspace
       * synchronizes, and an `auto` flag there would let one machine enable
       * background sync for every machine.
       *
       * `/api/cloud/devices` is a POST although it reads, because it LEAVES THE
       * MACHINE. It is the only route on this server that does so on a read, and
       * the page never calls it on mount.
       *
       * There is deliberately NO `/api/cloud/purge`. `staple cloud purge`
       * requires the repository id typed back, and the service checks it on the
       * wire (STA-256) — which proves the caller knew the id, not that a person
       * read the disclosure. A one-click irreversible remote deletion behind a
       * browser session is not something to add. If it ever appears in this list,
       * that is the review moment.
       */
      "/api/cloud/connect",
      "/api/cloud/connect/preview",
      "/api/cloud/consent",
      "/api/cloud/devices",
      "/api/cloud/devices/revoke",
      "/api/cloud/disconnect",
      "/api/cloud/status",
      /**
       * S17/S19/S21 (STA-278, STA-280, STA-282) — the PER-ROW cloud surface, and
       * the largest addition this golden has taken since S13. Read the shape
       * before the list, because the shape is the review.
       *
       * ## Why these exist beside `/api/cloud/*` rather than replacing them
       *
       * Every `/api/cloud/*` mutation above takes an optional `ws` and resolves
       * it through the server's `handleFor`. In HUB mode that resolves a slug. In
       * SINGLE-WORKSPACE mode — the ordinary `staple ui` in a repository — it
       * ignores the argument entirely and returns the workspace the server was
       * started on. That is correct for those routes, which are about the
       * workspace the settings dialog was opened on.
       *
       * It is catastrophic for a row in a machine-wide list: pressing Disconnect
       * on `bravo` would disconnect `alpha`, silently, on the common
       * configuration. So the routes below address the MACHINE REGISTRY by slug
       * and never touch the server's store cache. If one of them ever acquires a
       * `ws` parameter, or one of the routes above starts being used from the
       * workspace list, that is the review moment.
       * `test/ui-cloud-workspace-actions.test.ts` drives all six in
       * single-workspace mode for exactly this reason.
       *
       * ## Connect is still two routes, and still carries no endpoint
       *
       * `/api/cloud/workspace/connect/preview` is the only one of the six that
       * may name an endpoint, and `/api/cloud/workspace/connect` has no endpoint
       * field — only a slug and a ticket the server minted while returning a
       * preview. Adding a slug did not weaken that: a slug names a workspace this
       * machine has already registered, and no arrangement of registered
       * workspaces can spell a service address. The server additionally refuses a
       * ticket minted for a different workspace, by name, so the two-step
       * exchange cannot be walked sideways across rows.
       *
       * ## Which of them egress
       *
       * `/api/cloud/workspace/sync` and `/api/cloud/workspace/connect`, and
       * nothing else. `preview`, `consent` and `disconnect` read and write local
       * files, and `test/network-silence.test.ts` drives all three under a spy.
       *
       * ## There is still deliberately NO purge and NO bulk prune
       *
       * Purge for the reason stated above. Prune because STA-282 asks that "a
       * dead entry can be removed" — singular — and a route that swept every dead
       * row at once would be a second, coarser removal path whose blast radius
       * nobody had previewed row by row. `staple hub prune` remains the CLI verb
       * for that, and it previews by default.
       */
      "/api/cloud/workspace/connect",
      "/api/cloud/workspace/connect/preview",
      "/api/cloud/workspace/consent",
      "/api/cloud/workspace/disconnect",
      "/api/cloud/workspace/sync",
      /**
       * S16 (STA-275) added `/api/cloud/workspaces`, a GET, and it is the only
       * cloud route that is about MORE THAN ONE workspace.
       *
       * It reads the hub registry, each workspace's `repository.json` and the
       * connection records in the staple home, and returns every registered
       * workspace with its own connection state. It opens no workspace database
       * — a list that carried each workspace's counters would migrate every
       * project on the machine on every poll of the settings page — and it makes
       * no request, because `hubCloudReport` cannot reach the transport.
       *
       * It takes no `?refresh`, and that absence belongs in this pin rather than
       * only in a comment on the handler: a refresh across a hub is one
       * authenticated round trip PER WORKSPACE fired by one page load. If a
       * refresh parameter ever appears on this route, that is the review moment.
       */
      "/api/cloud/workspaces",
      // The certified plan of named issues: `staple compare` / `compare_plans`. GET, a read.
      "/api/compare",
      "/api/connections",
      "/api/document",
      // The bytes inside a base64 evidence document, served only when its SHA-256 holds. GET-only.
      "/api/document-file",
      "/api/events",
      "/api/explain",
      // The bytes of one attachment. GET-only. The type is sniffed again on the way out.
      "/api/file",
      /**
       * Agent flows: `/api/flows` and the reads under `/api/flow` are GET-only; `/api/flow/write` is
       * POST-only and Origin-checked. `test/flow-surfaces.test.ts` pins them against the CLI and MCP.
       * `allow-round` and `record` are POST-only too: a person's decision, from the Inbox
       * (`test/flow-attention-surfaces.test.ts`) and from the Flows page. The reads that page has of
       * tickets (`tickets`, `trail`, `waiting`) are in `test/flow-tickets.test.ts`.
       */
      "/api/flow",
      // The coordination gate blocks on a ticket or milestone (sources-current, verified-current, checkpoints-met). GET-only.
      "/api/flow-gates/check",
      // What Settings → Flows offers, and who last changed each of its settings. A read.
      "/api/flow-settings",
      "/api/flow/allow-round",
      "/api/flow/compare",
      // What the Flows page's editor judges a flow by. GET-only, a read (`test/flow-editor.test.ts`).
      "/api/flow/editor",
      "/api/flow/moves",
      "/api/flow/record",
      "/api/flow/resolve",
      "/api/flow/test",
      "/api/flow/tests",
      "/api/flow/tickets",
      "/api/flow/trail",
      "/api/flow/version",
      "/api/flow/versions",
      "/api/flow/write",
      "/api/flows",
      "/api/flows/waiting",
      // `staple forecast` / MCP `forecast`: GET-only, a read.
      "/api/forecast",
      /**
       * Setting workspaces up from the page (`src/ui/workspace-routes.ts`). `/api/fs/list`
       * READS, and is a POST behind the Origin check because it lists this computer's
       * folders (directories only, through `realpath`, at most 500) to whoever holds the
       * token. `test/ui-workspace-setup-routes.test.ts` pins every route here, its refusals
       * and its consent tickets; `test/network-silence.test.ts` drives them.
       */
      "/api/fs/list",
      "/api/gate/approve",
      "/api/gate/recall",
      "/api/gate/request",
      "/api/gate/request-changes",
      "/api/glyph/sanitize",
      "/api/graph",
      /**
       * Which program, release and page answers on a port, and its pid: what `staple open`
       * asks before starting a second server, and what a one-workspace page asks to find
       * the page for every workspace. GET-only; opens no database. `test/ui-running-server.test.ts`.
       */
      "/api/health",
      // User-level agent hook management and local verification (machine-local, never synced).
      "/api/hooks",
      "/api/hooks/apply",
      "/api/hooks/plan",
      "/api/hooks/verify",
      /**
       * S21 (STA-282) — the only `/api/hub/` route, and it is under `/api/hub/`
       * rather than `/api/cloud/` because it is NOT a cloud operation.
       *
       * It deletes one row from the machine registry and reaches nothing else: no
       * credential, no connection record, no workspace file. Filing it under
       * `cloud` would be a route name that lied about what it touches, and the
       * method gate's per-route reasoning is only worth anything while the names
       * are honest.
       *
       * It PREVIEWS BY DEFAULT — without `confirm` it writes nothing and answers
       * with what would happen, including how many cross-workspace links name the
       * row — which is what lets the confirmation state a fact rather than a
       * hope. It refuses a workspace that is still CONNECTED, because the
       * registry row is the only thing on this machine pointing at that
       * workspace's credential.
       *
       * `deleteHubRegistration` is what makes "never touches the workspace
       * database" structural rather than intended: it is handed a database
       * connection and a NAME, with no `fs` module and no workspace opener, so it
       * has nothing to delete a file with.
       *
       * It is NAMED in the method gate rather than matched by prefix, so that a
       * future `/api/hub/…` READ does not inherit a write pin nobody asked for.
       */
      /**
       * `POST /api/hub/backup` — S18 (STA-279). The hub backing ITSELF up.
       *
       * The only route on this surface that acts on the hub rather than on a
       * workspace, which is why it takes no `slug` and no `ws`: there is nothing
       * to name. That absence is the review moment — a body parameter appearing
       * here later would mean the hub had stopped being the subject.
       *
       * Writes the registry and its cross-links to a file in the staple home,
       * with every path dropped from the payload. It contains NO tasks, because
       * `hub.db` has no issues table; the response carries the counts so the
       * caller can see what it actually saved.
       *
       * Local, and therefore offered unconditionally — VP: "the main hub should
       * always have option to backup". It makes no network call, which is what
       * lets it live on a page `test/network-silence.test.ts` drives. Publishing
       * the same payload to a service is a separate and separately-consented act
       * and is deliberately not this route.
       */
      "/api/hub/backup",
      /**
       * ─── THE HUB-WIDE VERBS — S18 (STA-279) ────────────────────────────────
       *
       * Four routes whose subject is the whole machine registry. They close
       * S18's last acceptance criterion — *"Hub-wide connect, sync and
       * disconnect are performed from there"* — and the shape is the review, so
       * read it before the names.
       *
       * ## Why four routes and not a flag on the per-row five
       *
       * Because `{ slug: "*" }` or `{ all: true }` on
       * `/api/cloud/workspace/disconnect` would make "one workspace" and "every
       * workspace on the machine" the same request with one character between
       * them, behind one Origin check and one confirmation. The blast radius is
       * the thing being named here, and a route name is the only place on this
       * surface where it is legible from the outside. A reader auditing what a
       * loopback page can do should be able to see "this one is machine-wide"
       * without reading a handler.
       *
       * ## They are the existing fan-outs with one argument omitted
       *
       * `buildHubConnectPreview`, `syncAllWorkspaces` and
       * `performHubDisconnect` each take `workspaces?: readonly HubWorkspace[]`.
       * The `/api/cloud/workspace/*` routes pass a single-element array; these
       * pass nothing, so the enumeration is the registry. There is no new core
       * function, and therefore no second definition of "skippable" to drift
       * from `skipReasonFor`. If one of these ever grows its own enumeration,
       * that is the review moment.
       *
       * ## Connect is STILL two routes, and now carries N tickets
       *
       * `/api/hub/connect/preview` is the only one of the four that may name an
       * endpoint. It returns the fan-out preview — every registered workspace,
       * including every one it will skip and why — and mints ONE CONSENT TICKET
       * PER ACTIONABLE ROW. `/api/hub/connect` then carries
       * `{ consents: [{ slug, consent, digest }], token }` and has no endpoint
       * field and no repositoryId field at all.
       *
       * A ticket per row rather than one ticket for the gesture, and that is the
       * answer to the objection this feature was refused on for two tickets:
       * *"connecting every workspace at once spends one enrollment secret
       * against N services."* One ticket for the gesture would make the consent
       * a consent to a COUNT, and `willConnect: 9` is a number rather than a
       * disclosure. N tickets make it a consent to the ENUMERATION: each row's
       * endpoint, repository id, device id, label and credential store are
       * inside its own digest, and the server re-derives the whole enumeration
       * before the secret moves — so a workspace registered or connected while
       * the screen was up is a refusal naming it, not a silent tenth
       * connection.
       *
       * It deliberately offers no `--reconnect`: an already-connected workspace
       * is SKIPPED, with the preview naming the service it is already talking
       * to. Replacing N credentials and resetting N consents behind one press is
       * the unbounded blast radius the original refusal was actually about.
       *
       * ## Which of them egress
       *
       * `/api/hub/sync` and `/api/hub/connect`, and nothing else.
       * `/api/hub/connect/preview` cannot: `hub-preview.ts` imports nothing that
       * reaches `client.ts`, a walk `test/cloud-hub-connect.test.ts` makes
       * transitively. `/api/hub/disconnect` makes no request even as a courtesy
       * — a person who has decided to stop talking to a service must not need
       * that service's permission to stop — and it is NOT gated on
       * availability, because the credential is in the staple home and refusing
       * over an unmounted volume would leave a live secret behind for exactly
       * the workspace somebody is most likely to be disconnecting.
       * `test/network-silence.test.ts` drives the preview and the disconnect
       * under a real spy and deliberately does not list the sync.
       *
       * ## There is still deliberately NO /api/hub/purge
       *
       * For the reason `/api/cloud/purge` does not exist, multiplied by the size
       * of the registry: the purge confirmation the service checks (STA-256)
       * proves the caller knew an id, not that a person read what it destroys.
       * If a purge ever appears in this list, hub-wide least of all, that is the
       * review moment.
       */
      "/api/hub/connect",
      "/api/hub/connect/preview",
      /**
       * S22 (STA-283) — the HUB's own consent, and the fourth consent overall.
       *
       * It is a new route rather than a fourth key on `/api/cloud/consent` or
       * `/api/cloud/workspace/consent`, and that is the review. Both of those are
       * keyed by a REPOSITORY id, and the first resolves its workspace through
       * `handleFor`, which in single-workspace mode ignores the `ws` it is handed
       * and answers with the workspace the server booted on. A hub-scoped consent
       * sent either way would be written under the wrong subject — silently, on
       * the ordinary configuration. If `"registry"` ever appears in either of
       * those two `["auto", "backup"]` literals, that is the review moment.
       *
       * Writes one file in the staple home and makes NO request: unlike backup,
       * this consent has one half rather than two, because there is no wire
       * spelling for "this machine may describe itself". It is enforced entirely
       * on this side by `requireRegistryConsent` at the head of every egress path
       * in `hub-registry-service.ts`.
       */
      "/api/hub/consent",
      "/api/hub/disconnect",
      /**
       * Find in a folder: a bounded (20,000 folders), sliced, cancellable search as a job,
       * read by `status`, stopped by `cancel`, and its chosen finds put on the list by
       * `register` (hub rows only). POSTs, since their answers name folders.
       */
      "/api/hub/discover",
      "/api/hub/discover/cancel",
      "/api/hub/discover/register",
      "/api/hub/discover/status",
      /**
       * STA-289 — the rest of the hub registry leg, eleven routes under
       * `/api/hub/registry/`, each a POST named in the method gate and in
       * `CLOUD_LIFECYCLE_WRITES`, none matched by prefix.
       *
       * Their subject is the hub, addressed by `hub.storedHubId()` through the
       * service module and never through `handleFor`. None mints an identity except
       * `identity/mint`. `connect/preview` is the only one that may name an
       * endpoint, and `connect` redeems its ticket with no endpoint or repositoryId
       * field. `restore` takes the backup id, epoch and entity count its
       * confirmation showed and refuses if the service's list disagrees; `adopt`
       * applies only with the digest of the preview it was shown. Seven of them
       * reach the service, so none is on the page's mount path —
       * `test/network-silence.test.ts` drives each in its refusing form.
       */
      "/api/hub/registry/adopt",
      "/api/hub/registry/backup/consent",
      "/api/hub/registry/backup/create",
      "/api/hub/registry/backups",
      "/api/hub/registry/connect",
      "/api/hub/registry/connect/preview",
      "/api/hub/registry/disconnect",
      "/api/hub/registry/identity",
      "/api/hub/registry/identity/mint",
      "/api/hub/registry/publish",
      "/api/hub/registry/restore",
      "/api/hub/sync",
      "/api/hub/unregister",
      /**
       * The Workspaces view's list (GET), the read-only preview of adding or locating a
       * folder (every verdict, with a consent ticket bound to its digest), and the two
       * writes that redeem such a ticket and refuse (409) when the folder or the list
       * changed since the preview.
       */
      "/api/hub/workspaces",
      "/api/hub/workspaces/add",
      "/api/hub/workspaces/inspect",
      "/api/hub/workspaces/locate",
      "/api/inbox",
      "/api/integrations",
      "/api/integrations/write",
      "/api/issue",
      "/api/issue/status",
      "/api/issue/update",
      "/api/issues",
      /**
       * Settings → Labs (`core/labs-report.ts`): GET reads every experiment on this computer and
       * in a workspace, POST sets, resets or resolves one, as the person, behind the Origin check.
       * `test/labs-surfaces.test.ts` pins it against `staple labs --json`.
       */
      "/api/labs",
      // This machine's copy of a shared workspace's member list, or null. GET-only, local,
      // never a call to the sync service (`/api/cloud/members` is the refresh that is).
      "/api/members-cache",
      "/api/milestone",
      "/api/milestone-candidate",
      "/api/milestone/add",
      "/api/milestone/checkpoint",
      "/api/milestone/create",
      "/api/milestone/criterion",
      "/api/milestone/move",
      "/api/milestone/remove",
      "/api/milestone/reorder",
      "/api/milestone/update",
      "/api/milestones",
      // Phase 3: files two live tickets both change (a read) and a person's Defer or Proceed on them.
      "/api/overlaps",
      "/api/overlaps/decide",
      // Workspace Pages reads and writes, gated on this computer. See pages-http.test.ts.
      "/api/pages",
      "/api/pages/archive",
      "/api/pages/details",
      "/api/pages/diff",
      "/api/pages/get",
      "/api/pages/link",
      "/api/pages/promote",
      "/api/pages/restore",
      "/api/pages/retract",
      "/api/pages/revert",
      "/api/pages/search",
      "/api/pages/unarchive",
      "/api/pages/unlink",
      /**
       * The plan layer (design/plan.md): two reads that do not share the write family's prefix,
       * and the POST family `/api/plan/*`, the page writing as the person. Pinned in
       * test/plan-surfaces.test.ts against the CLI and MCP projections of the same plan.
       */
      "/api/plan",
      // The Plan files tray's read (test/plan-discovery-surfaces.test.ts); its writes are in the family.
      "/api/plan-files",
      "/api/plan-idea",
      "/api/plan/adopt",
      "/api/plan/blocker",
      // Many ideas and plain epics onto one horizon or off every one, each held to its own state (test/plan-horizon-archive.test.ts).
      "/api/plan/bulk-schedule",
      "/api/plan/capture",
      "/api/plan/decision",
      // The unified workflow's: the person schedules a plain epic (test/plain-epic-horizon.test.ts); 404 while it is off.
      "/api/plan/epic-horizon",
      "/api/plan/files-ignore",
      "/api/plan/files-import",
      // A horizon the person is done with, and back (test/plan-horizon-archive.test.ts).
      "/api/plan/horizon-archive",
      "/api/plan/horizon-create",
      "/api/plan/horizon-queue",
      "/api/plan/horizon-remove",
      "/api/plan/horizon-run",
      "/api/plan/horizon-unarchive",
      "/api/plan/horizon-update",
      "/api/plan/import",
      "/api/plan/promote",
      "/api/plan/question",
      "/api/plan/reset-baseline",
      "/api/plan/resolve",
      "/api/plan/scaffold",
      "/api/plan/unlink",
      "/api/plan/update",
      "/api/plugins",
      "/api/plugins/disable",
      "/api/poll",
      // Migration 009: one read (plural, GET-only) and four writes under the
      // singular prefix, the milestone family's shape.
      "/api/project/assign",
      "/api/project/create",
      "/api/project/delete",
      "/api/project/update",
      "/api/projects",
      // R2c (STA-168): two reads and one POST per mutating verb. The reads are
      // deliberately NOT under a writable prefix — `test/queue-surfaces.test.ts`
      // pins that `/api/queue` and `/api/queue/next` refuse a POST.
      "/api/queue",
      "/api/queue/enqueue",
      "/api/queue/move",
      "/api/queue/next",
      "/api/queue/prune",
      "/api/queue/remove",
      "/api/queue/reorder",
      // Every workspace's plan, one section each: the Queue page on All workspaces.
      "/api/queues",
      /**
       * The retraction registry: `/api/retract` withdraws a recorded action as the page's person
       * (POST, named in the method gate); `/api/retractable` lists what can be withdrawn (GET-only).
       * `test/phase4-http-api.test.ts` pins both.
       */
      "/api/retract",
      // Taking back everything one actor wrote, and what that would take: behind the `retraction` experiment (test/actor-retraction-surfaces.test.ts).
      "/api/retract-actor",
      "/api/retract-actor/preview",
      "/api/retractable",
      "/api/revisions",
      /**
       * Autopilot runs (design/runs.md): the page watches and stops, nothing more. Two reads
       * (`/api/runs` the list, `/api/run` one run by id for a link to it, both GET-only) and
       * four verbs under the singular prefix, the milestone family's shape; no start and no
       * continue, which only an agent does. `test/ui-runs.test.ts` pins them.
       */
      "/api/run",
      "/api/run/group",
      "/api/run/pause",
      "/api/run/resume",
      "/api/run/stop",
      "/api/runs",
      // A milestone group's Pause all and Stop all, across workspaces (test/phase3-milestone-runs-http.test.ts).
      "/api/runs/group/pause",
      "/api/runs/group/stop",
      // Full-text search: the ids whose written words match, for the toolbar.
      "/api/search",
      "/api/settings",
      "/api/source",
      "/api/source-repositories",
      "/api/sources/answer",
      "/api/sources/bump",
      // The source review's narrowed change (DESIGN-SPEC §4.10). GET-only; `test/phase4-http-api.test.ts`.
      "/api/sources/change",
      "/api/sources/detect",
      "/api/sources/verify",
      "/api/timing/quality",
      // Undoing a scaffold and what that would take: behind the `retraction` experiment (test/unscaffold-surfaces.test.ts).
      "/api/unscaffold",
      "/api/unscaffold/preview",
      // The updater's request to make way for the selected runtime: this computer only, with the
      // token in the header (test/updates-restart.test.ts).
      "/api/update/restart",
      // Harness-agnostic machine usage activity, ACP sessions, and optional plan limits.
      "/api/usage",
      // Voiding a mistake, what that would take, and restoring it: behind the `retraction`
      // experiment (test/void-surfaces.test.ts).
      "/api/void",
      "/api/void/preview",
      "/api/void/restore",
    ]);
  });

  /**
   * STA-124. The acceptance criterion is that BOTH graph producers carry `kind`
   * — this is the workspace branch; `Hub.graph()` is pinned in test/hub.test.ts.
   * They are separate code paths in separate files, which is exactly why the
   * field needs an assertion on each rather than one on "the graph".
   */
  it("carries the issue kind on every graph node", async () => {
    const graph = (await (await get("/api/graph")).json()) as {
      nodes: Array<{ id: string; kind: string; status: string; parent: string | null }>;
    };
    // CON-1 and CON-2 are the default horizons Now and Next, issues of the milestone kind.
    expect(Object.fromEntries(graph.nodes.map((n) => [n.id, n.kind]))).toEqual({
      "CON-1": "milestone",
      "CON-2": "milestone",
      "CON-3": "task",
      "CON-4": "task",
    });
    expect(Object.keys(graph.nodes[0]!).sort()).toEqual([
      "id",
      "kind",
      "parent",
      "status",
      "title",
      "workspace",
    ]);
  });

  it("documents why two canonical errors have no HTTP projection", () => {
    // Keyed by the canonical code, so a reader of error-contract.ts can see at a
    // glance which surfaces owe a projection and which structurally cannot.
    const gaps = {
      missing_actor: 'POST /api/action defaults actor to "ui", so a write is never unattributed',
      cursor_scope_mismatch: "no route accepts a cursor; /api/issues and /api/inbox return everything",
    };
    expect(Object.keys(gaps).sort()).toEqual(["cursor_scope_mismatch", "missing_actor"]);
    // The gap list and the projected list must together cover the canonical table.
    // revision_conflict LEFT this list in U2: the doc_restore action is a document
    // write, so a stale baseRevision now has an HTTP projection (see CASES).
    // duplicate LEFT it in U5, for the same kind of reason: the create action means
    // the normalized-title guard finally has a route that can raise it.
    const projected = new Set(CASES.map((c) => c.expected.code));
    expect([...projected].sort()).toEqual([
      "conflict",
      "duplicate",
      "not_found",
      "revision_conflict",
      "validation",
    ]);
  });

  /**
   * Runs LAST in the file on purpose: it is the only test here that adds a row, and
   * every golden above reads CON-3, CON-4, or a count-free shape. Keeping the writes
   * behind the reads means the read goldens never depend on what this created.
   */
  it("create answers a full Issue, attributed to the default \"ui\" actor", async () => {
    const response = await post({
      type: "create",
      title: "Contract created from the page",
      description: "made over HTTP",
      priority: "high",
      labels: ["ui", "u5"],
    });
    expect(response.status).toBe(200);
    expect(normalize(await response.json(), [home])).toEqual(
      issueGolden({
        identifier: "CON-5",
        title: "Contract created from the page",
        description: "made over HTTP",
        priority: "high",
        labels: ["ui", "u5"],
        createdBy: "ui",
      }),
    );
  });

  it("update patches only the keys it was given, and leaves the rest alone", async () => {
    const before = (await (await get("/api/issue?ref=CON-5")).json()) as { issue: Record<string, unknown> };
    expect(before.issue.labels).toEqual(["ui", "u5"]);

    // Title alone. The labels set must survive — the server builds the patch key by
    // key precisely so this cannot regress into a whole-object overwrite.
    const response = await post({ type: "update", ref: "CON-5", title: "Contract renamed from the page" });
    expect(response.status).toBe(200);
    const after = normalize(await response.json(), [home]) as Record<string, unknown>;
    expect(after.title).toBe("Contract renamed from the page");
    expect(after.labels).toEqual(["ui", "u5"]);
    expect(after.priority).toBe("high");
    expect(after.description).toBe("made over HTTP");
    // A property edit is not a status change: statusVersion must not tick.
    expect(after.statusVersion).toBe(0);
    expect(after.status).toBe("backlog");
  });

  it("a write with no actor is accepted and attributed to \"ui\"", async () => {
    const response = await post({ type: "comment", ref: "CON-3", body: "from the page" });
    expect(response.status).toBe(200);
    const comment = normalize(await response.json(), [home]) as Record<string, unknown>;
    expect(comment).toEqual({
      id: UUID,
      issueId: UUID,
      author: "ui",
      authorType: "user",
      body: "from the page",
      idempotencyKey: null,
      deletedAt: null,
      createdAt: ISO,
    });
  });
});

describe("the reserved goal-run actor name", () => {
  /** Every HTTP field that names who acts refuses `goal-run:…`, as the CLI and MCP do. */
  async function refused(response: Response): Promise<void> {
    // A thrown StapleError: the server's catch-all answers 409 with the store's code.
    expect(response.status).toBe(409);
    const body = JSON.stringify(await response.json());
    expect(body).toContain('"validation"');
    expect(body).toContain("reserved");
  }

  it("is refused in /api/action, the gate routes, the queue writes and the queue reads", async () => {
    const actor = "goal-run:mallory";
    await refused(await post({ type: "comment", ref: "CON-3", body: "sneaky", actor }));
    await refused(await post({ type: "checkout", ref: "CON-4", actor }));
    const write = (path: string, body: Record<string, unknown>) =>
      fetch(`${origin}${path}`, { method: "POST", headers: { "content-type": "application/json", "x-staple-token": token }, body: JSON.stringify(body) });
    await refused(await write("/api/gate/request", { ref: "CON-3", owner: "VP", actor }));
    await refused(await write("/api/queue/enqueue", { ref: "CON-4", actor }));
    await refused(await get(`/api/queue/next?actor=${encodeURIComponent(actor)}`));
    // Nothing was written under it.
    const issue = (await (await get("/api/issue?ref=CON-3")).json()) as { comments: Array<{ author: string }> };
    expect(issue.comments.map((comment) => comment.author)).not.toContain(actor);
  });
});
