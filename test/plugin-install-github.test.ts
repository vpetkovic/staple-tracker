import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createGhPluginRunner } from "../src/core/integrations/gh-process.js";
import { parsePluginSource } from "../src/core/plugins/source.js";
import { downloadPlugin } from "../src/core/plugins/github.js";
import { StapleError } from "../src/core/types.js";

const sha = "a".repeat(40);
const tag = { kind: "github", owner: "team", repo: "tools", ref: "v1" } as const;
const pinned = { ...tag, ref: sha };
const bytes = Buffer.from([0, 255, 1]);
const missing = async (): Promise<Buffer> => { throw new StapleError("not_found", "Absent"); };

it("parses local directories and GitHub tag or SHA sources without echoing credentials", () => {
  expect(parsePluginSource(".")).toEqual({ kind: "local", path: process.cwd() });
  expect(parsePluginSource("github:team/tools@v1")).toEqual(tag);
  expect(parsePluginSource("github:team/tools@" + sha)).toEqual(pinned);
  for (const input of ["https://user:private@example.org/x", "github:enterprise.example/team/tools@v1", "github:a/b",
    "github:../x@v1", "github:a/b@abc1234", "github:a/b@refs/heads/main", "github:a/b@../outside", "package.json"]) {
    expect(() => parsePluginSource(input)).toThrow(StapleError);
    expect(() => parsePluginSource(input)).not.toThrow(/private/);
  }
});

it("pins an annotated tag, release and exact asset id, following only checked HTTPS redirects", async () => {
  const requests: string[] = [];
  const result = await downloadPlugin(tag, { fetcher: async (url, init) => {
    requests.push(url);
    expect(init.redirect).toBe("manual");
    expect(init.credentials).toBe("omit");
    expect(new Headers(init.headers).has("authorization")).toBe(false);
    if (url.endsWith("/git/ref/tags/v1")) return Response.json({ object: { type: "tag", sha: "b".repeat(40) } });
    if (url.endsWith("/git/tags/" + "b".repeat(40))) return Response.json({ object: { type: "commit", sha } });
    if (url.endsWith("/releases/tags/v1")) return Response.json({ id: 2, tag_name: "v1", assets: [
      { name: "other", id: 4 }, { name: "staple-plugin.tgz", id: 5, browser_download_url: "https://bad.example/" },
    ] });
    if (url.endsWith("/releases/assets/5") && new Headers(init.headers).get("accept") === "application/octet-stream") return Response.redirect("https://release-assets.githubusercontent.com/data");
    if (url === "https://release-assets.githubusercontent.com/data") return new Response(bytes);
    throw Error("unexpected");
  }, gh: missing });
  expect(requests).toHaveLength(5);
  expect(result).toMatchObject({ bytes, stripRoot: false, source: { ...tag, commit: sha, releaseId: 2, assetId: 5 } });
});
it("uses the resolved lightweight commit without a release and refuses unverified branch refs", async () => {
  const result = await downloadPlugin(tag, { fetcher: async (url, init) => {
    if (url.endsWith("/git/ref/tags/v1")) return Response.json({ object: { type: "commit", sha } });
    if (url.endsWith("/releases/tags/v1")) return new Response("", { status: 404 });
    if (url.endsWith("/tarball/" + sha)) {
      if (new Headers(init.headers).get("accept") === "application/octet-stream") return new Response(null, { status: 415 });
      return Response.redirect("https://codeload.github.com/team/tools/legacy.tar.gz/" + sha);
    }
    if (url.startsWith("https://codeload.github.com/")) return new Response(bytes);
    throw Error("unexpected");
  }, gh: missing });
  expect(result).toMatchObject({ bytes, stripRoot: true, source: { commit: sha } });
  await expect(downloadPlugin({ ...tag, ref: "main" }, {
    fetcher: async () => new Response("", { status: 404 }), gh: missing,
  })).rejects.toThrow(/branch/);
});
it("retries private reads by fixed API path and keeps signed locations and failures private", async () => {
  const seen: string[] = [];
  const result = await downloadPlugin(tag, { fetcher: async () => new Response("private", { status: 403 }),
    gh: async endpoint => {
      seen.push(endpoint);
      if (endpoint.endsWith("/git/ref/tags/v1")) return Buffer.from(JSON.stringify({ object: { type: "commit", sha } }));
      if (endpoint.endsWith("/releases/tags/v1")) return Buffer.from(JSON.stringify({ id: 1, tag_name: "v1", assets: [{ name: "staple-plugin.tgz", id: 7 }] }));
      return bytes;
    } });
  expect(result.bytes).toEqual(bytes);
  expect(seen).toEqual(["repos/team/tools/git/ref/tags/v1", "repos/team/tools/releases/tags/v1", "repos/team/tools/releases/assets/7"]);
  for (const status of [401, 403, 404]) {
    await expect(downloadPlugin(pinned, { fetcher: async () => new Response("", { status }), gh: async () => {
      throw new Error("private");
    } })).rejects.toThrow(/GitHub/);
  }
});
it("refuses malicious redirects, oversized or stalled responses and rate limits", async () => {
  for (const location of ["http://github.com/x", "https://api.github.com.evil.test", "https://user@github.com/x", "https://github.com:444/x"]) {
    let calls = 0;
    await expect(downloadPlugin(pinned, { fetcher: async () => { calls++; return Response.redirect(location); }, gh: missing })).rejects.toThrow(/redirect/i);
    expect(calls).toBe(1);
  }
  for (const response of [new Response("x", { headers: { "content-length": "21000000" } }), new Response(Buffer.alloc(21000000))])
    await expect(downloadPlugin(pinned, { fetcher: async () => response, gh: missing })).rejects.toMatchObject({ code: "payload_too_large" });
  await expect(downloadPlugin(pinned, { fetcher: async () => new Response("", { status: 429 }), gh: missing })).rejects.toMatchObject({ code: "rate_limited" });
  await expect(downloadPlugin(pinned, { timeoutMs: 10, fetcher: (_, init) => new Promise((_, reject) =>
    init.signal!.addEventListener("abort", () => reject(new Error("private")))), gh: missing })).rejects.toThrow(/timed out/i);
});
it("allows binary gh reads only on exact plugin endpoints and bounds stdout", async () => {
  const dir = mkdtempSync(join(tmpdir(), "plugin-gh-"));
  try {
    const executable = join(dir, "gh");
    writeFileSync(executable, "#!" + process.execPath + "\n" + [
      'const args = process.argv.slice(2);',
      'if (!args.includes("GET") || !args.includes("github.com") || args.includes("--include")) process.exit(1);',
      'if (args.at(-1).includes("/releases/assets/") !== args.includes("Accept: application/octet-stream")) { console.error("HTTP 415"); process.exit(1); }',
      'process.stdout.write(Buffer.from([0,255,1]))',
    ].join("\n"), { mode: 0o700 });
    const run = createGhPluginRunner({ executable });
    for (const path of ["tarball/" + sha, "git/ref/tags/v1", "git/tags/" + sha, "releases/assets/7", "releases/tags/v1"])
      expect(await run("repos/team/tools/" + path)).toEqual(bytes);
    for (const path of ["repos/a/b/releases/assets/1?token=bad", "repos/a/b/tarball/main", "repos/a/b/git/ref/tags/../x", "user", "repos/a/../releases/assets/5"])
      await expect(run(path)).rejects.toMatchObject({ code: "validation" });
    await expect(createGhPluginRunner({ executable, maxBytes: 2 })("repos/a/b/releases/assets/8")).rejects.toMatchObject({ detail: { reason: "output_limit" } });
  } finally { rmSync(dir, { force: true, recursive: true }); }
});
it("times out while streaming even after successful response headers", async () => {
  let cancelled = false;
  const response = new Response(new ReadableStream({ cancel() { cancelled = true; } }));
  const download = downloadPlugin(pinned, { fetcher: async () => response, timeoutMs: 25, gh: missing });
  const expired = new Promise(resolve => setTimeout(resolve, 300));
  await expect(Promise.race([download, expired])).rejects.toThrow(/timed out/);
  expect(cancelled).toBe(true);
});
it("bounds metadata and rejects malformed resolutions and redirect loops", async () => {
  for (const data of [{ object: { type: "tree", sha } }, { object: { type: "commit", sha: "not-a-sha" } }])
    await expect(downloadPlugin(tag, { fetcher: async () => Response.json(data), gh: missing })).rejects.toThrow(/metadata/);
  await expect(downloadPlugin(tag, { fetcher: async () => new Response(Buffer.alloc(3 * 1024 * 1024)), gh: missing }))
    .rejects.toMatchObject({ code: "payload_too_large" });
  await expect(downloadPlugin(tag, { fetcher: async () => Response.redirect("https://github.com/loop"), gh: missing }))
    .rejects.toThrow(/redirect/);
});
it("starts a fresh metadata budget per read and gives the archive and gh two minutes", async () => {
  const signals: AbortSignal[] = [];
  await downloadPlugin(tag, { fetcher: async (url, init) => {
    signals.push(init.signal!);
    if (url.endsWith("/git/ref/tags/v1")) return Response.json({ object: { type: "commit", sha } });
    if (url.endsWith("/releases/tags/v1")) return Response.json({ id: 1, tag_name: "v1", assets: [] });
    return new Response("", { status: 401 });
  }, gh: async (_, options) => {
    expect(options?.timeoutMs).toBe(120_000);
    return bytes;
  } });
  expect(new Set(signals).size).toBe(3);
});
