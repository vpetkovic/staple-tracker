import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, onTestFinished, vi } from "vitest";

const execFileAsync = promisify(execFile);
import {
  DEFAULT_INTERVAL_MS,
  DEFAULT_MAX_ATTEMPTS,
  buildRegistryUrls,
  formatDuration,
  formatStepSummary,
  loadReleaseManifest,
  parseCliArgs,
  resolveCurrentDistTagVersion,
  validateExpectations,
  verifyPublishedDistTag,
} from "../scripts/verify-npm-dist-tag.mjs";

const COMMIT = "a".repeat(40);

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), "verify-npm-dist-tag-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe("verify-npm-dist-tag script", () => {
  it("validates channel, dist-tag, and version guards upfront", () => {
    expect(validateExpectations({ version: "0.6.0", channel: "stable" })).toEqual({
      version: "0.6.0",
      channel: "stable",
      distTag: "latest",
    });
    expect(
      validateExpectations({ version: "0.7.0-nightly.20261230.1", channel: "nightly" }),
    ).toEqual({
      version: "0.7.0-nightly.20261230.1",
      channel: "nightly",
      distTag: "nightly",
    });

    expect(() => validateExpectations({ version: "", channel: "stable" })).toThrow(/non-empty/);
    expect(() => validateExpectations({ version: "0.6.0", channel: "beta" })).toThrow(
      /Unsupported release channel/,
    );
    expect(() =>
      validateExpectations({
        version: "0.7.0-nightly.20261230.1",
        channel: "nightly",
        distTag: "latest",
      }),
    ).toThrow(/Nightly verification guard/);
    expect(() =>
      validateExpectations({ version: "0.6.0", channel: "nightly", distTag: "nightly" }),
    ).toThrow(/Nightly verification guard/);
    expect(() =>
      validateExpectations({
        version: "0.7.0-nightly.20261230.1",
        channel: "stable",
        distTag: "latest",
      }),
    ).toThrow(/Stable verification guard/);
    expect(() =>
      validateExpectations({ version: "0.6.0", channel: "stable", distTag: "nightly" }),
    ).toThrow(/Stable verification guard/);
  });

  it("verifies an immediate stable match against uncached endpoints and computes lag", async () => {
    const calls: Array<{ url: string; headers: Headers }> = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      calls.push({ url, headers: new Headers(init?.headers) });
      if (url.endsWith("/-/package/staple-cli/dist-tags")) {
        return Response.json({ latest: "0.6.0", nightly: "0.7.0-nightly.20261230.1" });
      }
      if (url.endsWith("/staple-cli/0.6.0")) {
        return Response.json({ name: "staple-cli", version: "0.6.0" });
      }
      return new Response("not found", { status: 404 });
    });
    const sleep = vi.fn(async () => {});
    const log = vi.fn();
    let ticks = 0;
    const now = () =>
      ticks++ === 0 ? new Date("2026-12-30T10:00:00.000Z") : new Date("2026-12-30T10:00:01.200Z");

    const result = await verifyPublishedDistTag({
      version: "0.6.0",
      channel: "stable",
      commit: COMMIT,
      publishedAt: "2026-12-30T09:52:34.000Z",
      intervalMs: 10,
      maxAttempts: 5,
      fetchImpl,
      sleep,
      now,
      log,
    });

    expect(result).toEqual({
      ok: true,
      packageName: "staple-cli",
      version: "0.6.0",
      channel: "stable",
      distTag: "latest",
      latest: "0.6.0",
      commit: COMMIT,
      publishedAt: "2026-12-30T09:52:34.000Z",
      verifiedAt: "2026-12-30T10:00:01.200Z",
      propagationLagMs: 447_200,
      attempts: 1,
      elapsedMs: 1_200,
    });
    expect(sleep).not.toHaveBeenCalled();
    expect(calls.map((c) => c.url)).toEqual([
      "https://registry.npmjs.org/-/package/staple-cli/dist-tags",
      "https://registry.npmjs.org/staple-cli/0.6.0",
    ]);
    for (const call of calls) {
      expect(call.headers.get("accept")).toBe("application/json");
      expect(call.headers.get("cache-control")).toBe("no-cache");
    }

    const summary = formatStepSummary(result);
    expect(summary).toContain("### Verified `staple-cli@0.6.0` on npm");
    expect(summary).toContain("7m 27s (447.2s)");
    expect(summary).toContain(COMMIT);
  });

  it("retries stale dist-tags, transient HTTP errors, and transport failures until eventual match", async () => {
    const target = "0.7.0-nightly.20261230.2";
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("ECONNRESET"))
      .mockResolvedValueOnce(new Response("gateway error", { status: 503 }))
      .mockResolvedValueOnce(Response.json({ latest: "0.6.0", nightly: "0.7.0-nightly.20261230.1" }))
      .mockResolvedValueOnce(Response.json({ latest: "0.6.0", nightly: target }))
      .mockResolvedValueOnce(Response.json({ name: "staple-cli", version: target }));

    const sleep = vi.fn(async () => {});
    const log = vi.fn();

    const result = await verifyPublishedDistTag({
      version: target,
      channel: "nightly",
      intervalMs: 25,
      maxAttempts: 6,
      fetchImpl,
      sleep,
      log,
    });

    expect(result.attempts).toBe(4);
    expect(result.distTag).toBe("nightly");
    expect(result.latest).toBe("0.6.0");
    expect(sleep).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledWith(25);
  });

  it("retries when dist-tag matches but version manifest is missing or mismatched", async () => {
    const target = "0.7.0-nightly.20261230.3";
    const fetchImpl = vi
      .fn<typeof fetch>()
      // Attempt 1: dist-tag matches, manifest 404
      .mockResolvedValueOnce(Response.json({ latest: "0.6.0", nightly: target }))
      .mockResolvedValueOnce(new Response("Not Found", { status: 404 }))
      // Attempt 2: dist-tag matches, manifest reports wrong version
      .mockResolvedValueOnce(Response.json({ latest: "0.6.0", nightly: target }))
      .mockResolvedValueOnce(Response.json({ name: "staple-cli", version: "0.7.0-nightly.20261230.2" }))
      // Attempt 3: dist-tag matches, manifest matches
      .mockResolvedValueOnce(Response.json({ latest: "0.6.0", nightly: target }))
      .mockResolvedValueOnce(Response.json({ name: "staple-cli", version: target }));

    const sleep = vi.fn(async () => {});
    const log = vi.fn();

    const result = await verifyPublishedDistTag({
      version: target,
      channel: "nightly",
      intervalMs: 10,
      maxAttempts: 4,
      fetchImpl,
      sleep,
      log,
    });

    expect(result.attempts).toBe(3);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("manifest check failed (HTTP 404)"));
    expect(log).toHaveBeenCalledWith(expect.stringContaining("version manifest reported"));
  });

  it("retries on invalid or non-object JSON responses from either endpoint", async () => {
    const target = "0.6.1";
    const fetchImpl = vi
      .fn<typeof fetch>()
      // Attempt 1: dist-tags returns malformed JSON
      .mockResolvedValueOnce(new Response("<html>bad gateway</html>", { status: 200 }))
      // Attempt 2: dist-tags returns array instead of object
      .mockResolvedValueOnce(Response.json(["0.6.1"]))
      // Attempt 3: dist-tags ok, manifest returns malformed JSON
      .mockResolvedValueOnce(Response.json({ latest: target }))
      .mockResolvedValueOnce(new Response("{broken", { status: 200 }))
      // Attempt 4: both ok
      .mockResolvedValueOnce(Response.json({ latest: target }))
      .mockResolvedValueOnce(Response.json({ version: target }));

    const sleep = vi.fn(async () => {});
    const log = vi.fn();

    const result = await verifyPublishedDistTag({
      version: target,
      channel: "stable",
      intervalMs: 5,
      maxAttempts: 5,
      fetchImpl,
      sleep,
      log,
    });

    expect(result.attempts).toBe(4);
    expect(sleep).toHaveBeenCalledTimes(3);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("invalid JSON response"));
    expect(log).toHaveBeenCalledWith(expect.stringContaining("unexpected non-object JSON payload"));
  });

  it("fails immediately without retrying if a nightly release unexpectedly moves dist-tag latest", async () => {
    const target = "0.7.0-nightly.20261230.9";
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ latest: target, nightly: target }));
    const sleep = vi.fn(async () => {});

    await expect(
      verifyPublishedDistTag({
        version: target,
        channel: "nightly",
        intervalMs: 10,
        maxAttempts: 5,
        fetchImpl,
        sleep,
        log: vi.fn(),
      }),
    ).rejects.toThrow(/unexpectedly moved npm dist-tag 'latest'/);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("fails after exhausting maxAttempts when registry never propagates", async () => {
    const target = "0.7.0-nightly.20261230.5";
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        Response.json({ latest: "0.6.0", nightly: "0.7.0-nightly.20261230.1" }),
      );
    const sleep = vi.fn(async () => {});

    await expect(
      verifyPublishedDistTag({
        version: target,
        channel: "nightly",
        intervalMs: 10,
        maxAttempts: 3,
        fetchImpl,
        sleep,
        log: vi.fn(),
      }),
    ).rejects.toThrow(/did not verify staple-cli@0\.7\.0-nightly\.20261230\.5 after 3 attempt\(s\)/);

    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it("defaults to 10s polling interval and 90 attempts (15-minute window)", () => {
    expect(DEFAULT_INTERVAL_MS).toBe(10_000);
    expect(DEFAULT_MAX_ATTEMPTS).toBe(90);
    expect(buildRegistryUrls(undefined, undefined, "0.7.0-nightly.20261230.1")).toEqual({
      distTagsUrl: "https://registry.npmjs.org/-/package/staple-cli/dist-tags",
      manifestUrl: "https://registry.npmjs.org/staple-cli/0.7.0-nightly.20261230.1",
    });
    expect(formatDuration(4500)).toBe("4.5s");
    expect(formatDuration(447_200)).toBe("7m 27s (447.2s)");
  });

  it("resolves current dist-tag version for manual workflow_dispatch without an explicit version", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ latest: "0.6.0", nightly: "0.7.0-nightly.20261230.1" }));
    await expect(resolveCurrentDistTagVersion({ channel: "nightly", fetchImpl })).resolves.toBe(
      "0.7.0-nightly.20261230.1",
    );

    const missingFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ latest: "0.6.0" }));
    await expect(
      resolveCurrentDistTagVersion({ channel: "nightly", fetchImpl: missingFetch }),
    ).rejects.toThrow(/dist-tag 'nightly' is missing/);
  });

  it("loads a manifest file and executes the CLI end-to-end against a mock registry server", async () => {
    const dir = makeTempDir();
    const manifestPath = join(dir, "published-npm-release.json");
    const summaryPath = join(dir, "summary.md");
    const target = "0.7.0-nightly.20261230.7";
    const publishedAt = new Date(Date.now() - 5_000).toISOString();

    writeFileSync(
      manifestPath,
      JSON.stringify({
        version: target,
        channel: "nightly",
        distTag: "nightly",
        commit: COMMIT,
        publishedAt,
      }),
      "utf8",
    );

    expect(loadReleaseManifest(manifestPath)).toEqual({
      version: target,
      channel: "nightly",
      distTag: "nightly",
      commit: COMMIT,
      publishedAt,
    });

    const parsed = parseCliArgs(
      ["--manifest", manifestPath, "--interval-ms", "50", "--max-attempts", "3"],
      {},
    );
    expect(parsed.manifestPath).toBe(manifestPath);
    expect(parsed.intervalMs).toBe(50);
    expect(parsed.maxAttempts).toBe(3);

    const server = createServer((req, res) => {
      if (req.url === "/-/package/staple-cli/dist-tags") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ latest: "0.6.0", nightly: target }));
        return;
      }
      if (req.url === `/staple-cli/${encodeURIComponent(target)}`) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ name: "staple-cli", version: target }));
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });

    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", () => resolveListen()));
    onTestFinished(
      () => new Promise<void>((resolveClose) => server.close(() => resolveClose())),
    );
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Expected ephemeral TCP port");
    }

    const { stdout: out } = await execFileAsync(
      process.execPath,
      [
        "scripts/verify-npm-dist-tag.mjs",
        "--manifest",
        manifestPath,
        "--registry",
        `http://127.0.0.1:${address.port}`,
        "--interval-ms",
        "10",
        "--max-attempts",
        "3",
        "--summary-file",
        summaryPath,
      ],
      { encoding: "utf8" },
    );

    expect(out).toContain(`OK: npm dist-tag 'nightly' = ${target}`);
    const summary = readFileSync(summaryPath, "utf8");
    expect(summary).toContain(`### Verified \`staple-cli@${target}\` on npm`);
    expect(summary).toContain("Registry propagation lag:");
    expect(summary).toContain(COMMIT);
  });
});

describe("release & verify-npm-release workflow handoff", () => {
  it("removes the blocking npm view loop from release.yml and uploads the release manifest artifact", () => {
    const releaseYml = readFileSync(".github/workflows/release.yml", "utf8").replace(/^ *#.*$/gm, "");
    const jobs = new Map(
      [...releaseYml.matchAll(/^  ([\w-]+):\n((?:(?:    .*)?\n)*)/gm)].map(
        ([, name, body]) => [name, body!] as const,
      ),
    );
    const publish = jobs.get("publish");
    expect(publish).toBeDefined();

    // All pre-publish safety gates and npm publish --provenance remain intact.
    expect(publish).toContain("name: Verify release metadata and dist-tag safety");
    expect(publish).toContain('npm publish ./dist-package --provenance --access public --tag "${DIST_TAG}"');

    // Blocking 10-minute dist-tag polling loop is gone from publish.
    expect(publish).not.toContain("Verify published dist-tag matches version");
    expect(publish).not.toContain("npm view staple-cli dist-tags");

    // Artifact handoff matches what verify-npm-release.yml downloads.
    expect(publish).toContain("published-npm-release.json");
    expect(publish).toContain("uses: actions/upload-artifact@v4");
    expect(publish).toMatch(/name:\s*published-npm-release\b/);
    expect(publish).toMatch(/retention-days:\s*7\b/);
    expect(publish).toContain("name: Write release summary");
    expect(publish).toContain("Verify npm release");
  });

  it("wires verify-npm-release.yml to Release workflow_run and manual workflow_dispatch with minimal permissions", () => {
    const verifyYml = readFileSync(".github/workflows/verify-npm-release.yml", "utf8").replace(
      /^ *#.*$/gm,
      "",
    );

    expect(verifyYml).toMatch(/^name:\s*Verify npm release\b/m);
    expect(verifyYml).toContain("workflow_run:");
    expect(verifyYml).toMatch(/workflows:\s*\["Release"\]/);
    expect(verifyYml).toMatch(/types:\s*\[completed\]/);
    expect(verifyYml).toContain("workflow_dispatch:");
    expect(verifyYml).toMatch(/github\.event\.workflow_run\.conclusion == 'success'/);

    // Minimal read-only permissions (never OIDC publish or Cloudflare secrets).
    expect(verifyYml).toMatch(/contents:\s*read/);
    expect(verifyYml).toMatch(/actions:\s*read/);
    expect(verifyYml).not.toMatch(/id-token:\s*write/);
    expect(verifyYml).not.toMatch(/contents:\s*write/);

    // Handles skipped nightlies cleanly when no artifact was uploaded, and downloads the exact artifact name.
    expect(verifyYml).toContain("actions/runs/${WORKFLOW_RUN_ID}/artifacts");
    expect(verifyYml).toContain("uses: actions/download-artifact@v4");
    expect(verifyYml).toMatch(/name:\s*published-npm-release\b/);
    expect(verifyYml).toContain("run-id: ${{ github.event.workflow_run.id }}");
    expect(verifyYml).toContain("node scripts/verify-npm-dist-tag.mjs --manifest");
  });
});
