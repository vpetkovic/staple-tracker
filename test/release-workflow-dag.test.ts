import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

type JobResult = "success" | "failure" | "cancelled" | "skipped";

interface ParsedJob {
  name: string;
  body: string;
  needs: string[];
  ifExpr?: string;
}

function stripComments(yaml: string): string {
  return yaml.replace(/^ *#.*$/gm, "");
}

function parseJobs(yamlPath: string): Map<string, ParsedJob> {
  const raw = stripComments(readFileSync(yamlPath, "utf8"));
  const jobsSection = raw.split(/^jobs:\s*$/m)[1];
  if (!jobsSection) throw new Error(`No jobs: section found in ${yamlPath}`);
  const jobs = new Map<string, ParsedJob>();
  for (const [, name, body] of jobsSection.matchAll(/^  ([\w-]+):\n((?:(?:    .*)?\n)*)/gm)) {
    const needsInline = /^    needs:\s*\[([^\]]+)\]/m.exec(body!);
    const needsSingle = /^    needs:\s*([\w-]+)\s*$/m.exec(body!);
    const needs = needsInline
      ? needsInline[1]!.split(",").map((s) => s.trim()).filter(Boolean)
      : needsSingle
        ? [needsSingle[1]!]
        : [];

    let ifExpr: string | undefined;
    const ifFolded = /^    if:\s*>-?\s*\n((?:      .*\n)+)/m.exec(body!);
    const ifInline = /^    if:\s*(.+)$/m.exec(body!);
    if (ifFolded) {
      ifExpr = ifFolded[1]!.trim();
    } else if (ifInline) {
      ifExpr = ifInline[1]!.trim();
    }

    jobs.set(name!, { name: name!, body: body!, needs, ifExpr });
  }
  return jobs;
}

interface EvalContext {
  cancelled: boolean;
  needs: Record<string, { result: JobResult; outputs: Record<string, string> }>;
}

/**
 * Minimal recursive-descent evaluator for GitHub Actions job `if:` expressions
 * supporting `!`, `&&`, `||`, `==`, `!=`, parentheses, `cancelled()`, `always()`,
 * string literals, and `needs.<job>.result` / `needs.<job>.outputs.<key>`.
 * Mirrors GHA's implicit `success()` gate when no status check function appears.
 */
function evalJobIf(job: ParsedJob, ctx: EvalContext): boolean {
  const rawExpr = job.ifExpr ?? "";
  const stripped = rawExpr.replace(/^\$\{\{\s*/, "").replace(/\s*\}\}$/, "").trim();
  const hasStatusFn = /\b(?:always|cancelled|failure|success)\s*\(/.test(stripped);

  if (!hasStatusFn) {
    if (ctx.cancelled) return false;
    for (const dep of job.needs) {
      if (ctx.needs[dep]?.result !== "success") return false;
    }
    if (!stripped) return true;
  }

  const tokens = stripped.match(/&&|\|\||==|!=|[!()]|'[^']*'|[A-Za-z_][\w.-]*(?:\(\))?/g) ?? [];
  let pos = 0;

  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  function parseOr(): unknown {
    let left = parseAnd();
    while (peek() === "||") {
      consume();
      const right = parseAnd();
      left = Boolean(left) || Boolean(right);
    }
    return left;
  }

  function parseAnd(): unknown {
    let left = parseEquality();
    while (peek() === "&&") {
      consume();
      const right = parseEquality();
      left = Boolean(left) && Boolean(right);
    }
    return left;
  }

  function parseEquality(): unknown {
    let left = parseUnary();
    while (peek() === "==" || peek() === "!=") {
      const op = consume();
      const right = parseUnary();
      left = op === "==" ? left === right : left !== right;
    }
    return left;
  }

  function parseUnary(): unknown {
    if (peek() === "!") {
      consume();
      return !parseUnary();
    }
    return parsePrimary();
  }

  function parsePrimary(): unknown {
    const tok = consume();
    if (!tok) throw new Error(`Unexpected end of expression: ${stripped}`);
    if (tok === "(") {
      const val = parseOr();
      if (consume() !== ")") throw new Error(`Expected ')' in expression: ${stripped}`);
      return val;
    }
    if (tok.startsWith("'") && tok.endsWith("'")) {
      return tok.slice(1, -1);
    }
    if (tok === "cancelled()") return ctx.cancelled;
    if (tok === "always()") return true;
    if (tok === "success()") {
      return !ctx.cancelled && job.needs.every((dep) => ctx.needs[dep]?.result === "success");
    }
    const resMatch = /^needs\.([\w-]+)\.result$/.exec(tok);
    if (resMatch) return ctx.needs[resMatch[1]!]?.result ?? "";
    const outMatch = /^needs\.([\w-]+)\.outputs\.([\w-]+)$/.exec(tok);
    if (outMatch) return ctx.needs[outMatch[1]!]?.outputs[outMatch[2]!] ?? "";
    throw new Error(`Unsupported token ${JSON.stringify(tok)} in expression: ${stripped}`);
  }

  const result = parseOr();
  if (pos !== tokens.length) {
    throw new Error(`Unparsed tokens ${JSON.stringify(tokens.slice(pos))} in expression: ${stripped}`);
  }
  return Boolean(result);
}

function topoSort(jobs: Map<string, ParsedJob>): string[] {
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const order: string[] = [];

  function visit(name: string) {
    if (visited.has(name)) return;
    if (visiting.has(name)) throw new Error(`Cycle detected involving job ${name}`);
    visiting.add(name);
    const job = jobs.get(name);
    if (!job) throw new Error(`Unknown job referenced in needs: ${name}`);
    for (const dep of job.needs) visit(dep);
    visiting.delete(name);
    visited.add(name);
    order.push(name);
  }

  for (const name of jobs.keys()) visit(name);
  return order;
}

function simulateRelease(
  jobs: Map<string, ParsedJob>,
  options: {
    planOutputs: Record<string, string>;
    planResult?: JobResult;
    overrides?: Partial<Record<string, JobResult>>;
    cancelled?: boolean;
  },
): Record<string, JobResult> {
  const order = topoSort(jobs);
  const results: Record<string, JobResult> = {};
  const needsCtx: EvalContext["needs"] = {};

  for (const name of order) {
    if (name === "plan") {
      const res = options.planResult ?? "success";
      results[name] = res;
      needsCtx[name] = { result: res, outputs: options.planOutputs };
      continue;
    }
    const job = jobs.get(name)!;
    const override = options.overrides?.[name];
    let res: JobResult;
    if (override !== undefined) {
      res = override;
    } else {
      const shouldRun = evalJobIf(job, { cancelled: options.cancelled ?? false, needs: needsCtx });
      res = shouldRun ? "success" : "skipped";
    }
    results[name] = res;
    needsCtx[name] = { result: res, outputs: {} };
  }

  return results;
}

const CI_REUSABLE_LANES = ["unit", "browser", "worker", "oldest-node", "server-image"] as const;

describe("release.yml and ci.yml DAG and safety invariants", () => {
  const releaseRaw = stripComments(readFileSync(".github/workflows/release.yml", "utf8"));
  const ciRaw = stripComments(readFileSync(".github/workflows/ci.yml", "utf8"));
  const releaseJobs = parseJobs(".github/workflows/release.yml");
  const ciJobs = parseJobs(".github/workflows/ci.yml");

  it("forms a valid acyclic DAG in both workflows", () => {
    expect(topoSort(releaseJobs)).toHaveLength(releaseJobs.size);
    expect(topoSort(ciJobs)).toHaveLength(ciJobs.size);
  });

  it("merges nightly-notes into plan while preserving OIDC and secret isolation", () => {
    expect(releaseJobs.has("nightly-notes")).toBe(false);
    expect(releaseRaw).not.toMatch(/\bneeds\.nightly-notes\b/);

    const plan = releaseJobs.get("plan")!;
    expect(plan.body).toContain("actions: read");
    expect(plan.body).toContain("pull-requests: read");
    expect(plan.body).not.toMatch(/id-token:\s*write/);
    expect(plan.body).not.toMatch(/packages:\s*write/);
    expect(plan.body).not.toMatch(/contents:\s*write/);
    expect(plan.body).toContain("ANTHROPIC_API_KEY");
    expect(plan.body).toContain("scripts/generate-release-notes.mjs");
    expect(plan.body).toContain("name: nightly-release-notes");
    expect(plan.body).toContain("ci_tested: ${{ steps.ci-reuse.outputs.ci_tested }}");

    // Only publish has id-token: write; publish has no Anthropic or Cloudflare secrets and no packages: write.
    for (const [name, job] of releaseJobs) {
      if (name === "publish") {
        expect(job.body).toMatch(/id-token:\s*write/);
        expect(job.body).not.toContain("ANTHROPIC_API_KEY");
        expect(job.body).not.toMatch(/packages:\s*write/);
      } else {
        expect(job.body, `${name} must not have id-token: write`).not.toMatch(/id-token:\s*write/);
      }
      if (name === "publish-image") {
        expect(job.body).toMatch(/packages:\s*write/);
      } else {
        expect(job.body, `${name} must not have packages: write`).not.toMatch(/packages:\s*write/);
      }
    }
  });

  it("reuses repo-only non-expired tested-tree artifacts and supports force_full_gates", () => {
    expect(releaseRaw).toMatch(/cron:\s*"23 2 \* \* \*"/);
    expect(releaseRaw).toContain("force_full_gates:");

    const plan = releaseJobs.get("plan")!;
    expect(plan.body).toContain('git rev-parse "${TARGET_COMMIT}^{tree}"');
    expect(plan.body).toContain("actions/artifacts?name=tested-tree-${TREE}");
    expect(plan.body).toContain("select(.expired | not)");
    expect(plan.body).toContain("select(.workflow_run.head_repository_id == .workflow_run.repository_id)");
    expect(plan.body).toContain("FORCE_FULL_GATES");

    // ci.yml uploads tested-tree on PRs AND pushes to master when full lanes ran (after Every job passed).
    const gates = ciJobs.get("gates")!;
    expect(gates.body).toContain("github.event_name == 'pull_request'");
    expect(gates.body).toContain("github.event_name == 'push' && github.ref == 'refs/heads/master' && needs.tested.outputs.already != 'true'");
    expect(gates.body).toContain("name: tested-tree-${{ steps.tree.outputs.id }}");
  });

  it("runs release-specific package and schema-matrix suites inside build when CI is reused", () => {
    const build = releaseJobs.get("build")!;
    expect(build.needs).toEqual(["plan"]);
    expect(build.body).toContain("needs.plan.outputs.ci_tested == 'true'");
    expect(build.body).toContain("STAPLE_TEST_SKIP_BROWSER_PROBE: \"1\"");
    expect(build.body).toContain("test/package-payload.test.ts");
    expect(build.body).toContain("test/package-tarball.test.ts");
    expect(build.body).toContain("test/install-real-package.test.ts");
    expect(build.body).toContain("test/install-schema-matrix.test.ts");
  });

  it("unchains publish-image from blocking publish while keeping both gated on deploy-worker", () => {
    const publishImage = releaseJobs.get("publish-image")!;
    const publish = releaseJobs.get("publish")!;

    expect(publishImage.needs).toContain("deploy-worker");
    expect(publish.needs).toContain("deploy-worker");
    expect(publish.needs).not.toContain("publish-image");
    expect(publish.ifExpr).not.toContain("publish-image");
  });

  it("caches worker/package-lock.json on worker-installing release jobs and probes Chromium on cache hit", () => {
    for (const jobName of ["worker", "oldest-node", "build", "deploy-worker"]) {
      const job = releaseJobs.get(jobName)!;
      expect(job.body, `${jobName} should cache both lockfiles`).toContain("cache-dependency-path:");
      expect(job.body, `${jobName} should include worker/package-lock.json`).toContain("worker/package-lock.json");
    }

    for (const [label, job] of [
      ["release.yml browser", releaseJobs.get("browser")!],
      ["ci.yml browser", ciJobs.get("browser")!],
    ] as const) {
      expect(job.body, `${label} should probe chromium.launch() on cache hit`).toContain("chromium.launch()");
      expect(job.body, `${label} should keep install-deps fallback`).toContain(
        `npx ${"playwright"}-core install-deps chromium`,
      );
    }
  });

  it("runs only build + release-specific gates when ci_tested=true (stable & nightly)", () => {
    for (const channel of ["stable", "nightly"] as const) {
      const res = simulateRelease(releaseJobs, {
        planOutputs: { should_publish: "true", channel, ci_tested: "true" },
      });
      expect(res["release-body"]).toBe(channel === "stable" ? "success" : "skipped");
      for (const lane of CI_REUSABLE_LANES) {
        expect(res[lane], `${channel} ci_tested=true should skip ${lane}`).toBe("skipped");
      }
      expect(res["build"]).toBe("success");
      expect(res["deploy-worker"]).toBe("success");
      expect(res["publish-image"]).toBe("success");
      expect(res["publish"]).toBe("success");
    }
  });

  it("runs all test lanes when ci_tested=false (stable, nightly, or force_full_gates=true)", () => {
    for (const channel of ["stable", "nightly"] as const) {
      const res = simulateRelease(releaseJobs, {
        planOutputs: { should_publish: "true", channel, ci_tested: "false" },
      });
      expect(res["release-body"]).toBe(channel === "stable" ? "success" : "skipped");
      for (const lane of CI_REUSABLE_LANES) {
        expect(res[lane], `${channel} ci_tested=false should run ${lane}`).toBe("success");
      }
      expect(res["build"]).toBe("success");
      expect(res["deploy-worker"]).toBe("success");
      expect(res["publish-image"]).toBe("success");
      expect(res["publish"]).toBe("success");
    }
  });

  it("skips every downstream job when should_publish=false", () => {
    const res = simulateRelease(releaseJobs, {
      planOutputs: { should_publish: "false", channel: "nightly", ci_tested: "" },
    });
    for (const [name, status] of Object.entries(res)) {
      if (name === "plan") continue;
      expect(status, `${name} must be skipped when should_publish=false`).toBe("skipped");
    }
  });

  it("blocks deploy-worker, publish-image, and publish if ANY gate fails or is cancelled", () => {
    const allGates = [...CI_REUSABLE_LANES, "build"] as const;

    for (const ciTested of ["false", "true"] as const) {
      for (const gate of allGates) {
        for (const badState of ["failure", "cancelled"] as const) {
          const res = simulateRelease(releaseJobs, {
            planOutputs: { should_publish: "true", channel: "nightly", ci_tested: ciTested },
            overrides: { [gate]: badState },
          });
          expect(res["deploy-worker"], `${gate}=${badState} (ci_tested=${ciTested}) must block deploy-worker`).toBe("skipped");
          expect(res["publish-image"], `${gate}=${badState} (ci_tested=${ciTested}) must block publish-image`).toBe("skipped");
          expect(res["publish"], `${gate}=${badState} (ci_tested=${ciTested}) must block publish`).toBe("skipped");
        }
      }
    }
  });

  it("never accepts a skipped CI lane when ci_tested != true, nor a skipped build even when ci_tested=true", () => {
    for (const lane of CI_REUSABLE_LANES) {
      const res = simulateRelease(releaseJobs, {
        planOutputs: { should_publish: "true", channel: "stable", ci_tested: "false" },
        overrides: { [lane]: "skipped" },
      });
      expect(res["deploy-worker"], `${lane}=skipped with ci_tested=false must block deploy-worker`).toBe("skipped");
      expect(res["publish-image"], `${lane}=skipped with ci_tested=false must block publish-image`).toBe("skipped");
      expect(res["publish"], `${lane}=skipped with ci_tested=false must block publish`).toBe("skipped");
    }

    const skippedBuild = simulateRelease(releaseJobs, {
      planOutputs: { should_publish: "true", channel: "stable", ci_tested: "true" },
      overrides: { build: "skipped" },
    });
    expect(skippedBuild["deploy-worker"]).toBe("skipped");
    expect(skippedBuild["publish-image"]).toBe("skipped");
    expect(skippedBuild["publish"]).toBe("skipped");
  });

  it("blocks both publish-image and publish when deploy-worker fails or workflow is cancelled", () => {
    for (const badState of ["failure", "cancelled"] as const) {
      const res = simulateRelease(releaseJobs, {
        planOutputs: { should_publish: "true", channel: "stable", ci_tested: "true" },
        overrides: { "deploy-worker": badState },
      });
      expect(res["publish-image"]).toBe("skipped");
      expect(res["publish"]).toBe("skipped");
    }

    const cancelledRun = simulateRelease(releaseJobs, {
      planOutputs: { should_publish: "true", channel: "nightly", ci_tested: "true" },
      cancelled: true,
    });
    expect(cancelledRun["deploy-worker"]).toBe("skipped");
    expect(cancelledRun["publish-image"]).toBe("skipped");
    expect(cancelledRun["publish"]).toBe("skipped");
  });
});
