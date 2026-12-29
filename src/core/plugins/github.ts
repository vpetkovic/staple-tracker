import { z } from "zod/v4";
import { createGhPluginRunner, type GhPluginRunner } from "../integrations/gh-process.js";
import { StapleError } from "../types.js";
import { archiveLimit } from "./archive.js";
import { PLUGIN_LIMITS } from "./limits.js";
import { commitPattern, githubSourceSchema, type GitHubSource } from "./source.js";

export interface PluginNetwork {
  fetcher?: (url: string, init: RequestInit) => Promise<Response>;
  gh?: GhPluginRunner;
  timeoutMs?: number;
}
const hosts = new Set(["api.github.com", "github.com", "codeload.github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"]);
const object = z.object({ object: z.object({ type: z.enum(["tag", "commit"]), sha: z.string().regex(commitPattern) }) });
const release = z.object({ id: z.int().positive(), tag_name: z.string(), assets: z.array(z.object({ name: z.string(), id: z.int().positive() })) });

function rateLimit(): never {
  throw new StapleError("rate_limited", "GitHub rate limit reached. Try again later or sign in with gh auth login.");
}

async function read(endpoint: string, binary: boolean, network: PluginNetwork): Promise<Buffer> {
  const timeoutMs = network.timeoutMs ?? (binary ? 120_000 : 30_000);
  const signal = AbortSignal.timeout(timeoutMs);
  try { return await fetchBytes(endpoint, binary, network, signal, timeoutMs); }
  catch (e) {
    if (signal.aborted) throw new StapleError("unavailable", "GitHub download timed out. Try again.");
    throw e;
  }
}

async function fetchBytes(endpoint: string, binary: boolean, network: PluginNetwork, signal: AbortSignal, timeoutMs: number): Promise<Buffer> {
  const limit = binary ? PLUGIN_LIMITS.archiveBytes : 2 * 1024 * 1024;
  let url = new URL("https://api.github.com/" + endpoint);
  for (let hop = 0; hop <= 5; hop++) {
    if (!hosts.has(url.hostname) || url.protocol !== "https:" || url.username || url.password || url.port)
      throw new StapleError("forbidden", "GitHub redirected to an untrusted location. Check the source.");
    const response = await (network.fetcher ?? fetch)(url.href, {
      signal, redirect: "manual", credentials: "omit",
      headers: { Accept: binary && endpoint.includes("/releases/assets/") ? "application/octet-stream" : "application/vnd.github+json" },
    });
    if (!response.ok) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      if ([301, 302, 303, 307, 308].includes(response.status) && location) {
        url = new URL(location, url);
        continue;
      }
      if (response.status === 429) rateLimit();
      if (![401, 403, 404].includes(response.status))
        throw new StapleError("unavailable", "GitHub could not serve the plugin. Try again later.");
      // Always retry the original fixed API endpoint. A signed redirect never goes to gh.
      try {
        const gh = network.gh ?? createGhPluginRunner({ maxBytes: limit });
        const bytes = await gh(endpoint, { signal, timeoutMs });
        if (bytes.length > limit) archiveLimit();
        return bytes;
      } catch (error) {
        if (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0") rateLimit();
        if (error instanceof StapleError) {
          if (response.status === 404 && (error.detail?.reason === "missing_cli" || error.code === "auth"))
            throw new StapleError("not_found", "GitHub could not find the plugin. For private repositories, run gh auth login.");
          throw error;
        }
        throw new StapleError("auth", "Check GitHub access with gh auth status.");
      }
    }
    const reader = response.body?.getReader();
    if (!reader) throw new StapleError("unavailable", "GitHub returned an empty response. Check the revision.");
    // A response stream can remain open after headers, even when a fetcher
    // no longer observes the request signal.
    const stop = () => { void reader.cancel().catch(() => {}); };
    signal.addEventListener("abort", stop, { once: true });
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      signal.throwIfAborted();
      if (Number(response.headers.get("content-length")) > limit) archiveLimit();
      for (;;) {
        const { done, value } = await reader.read();
        signal.throwIfAborted();
        if (done) return Buffer.concat(chunks, size);
        size += value.byteLength;
        if (size > limit) archiveLimit();
        chunks.push(value);
      }
    } finally {
      signal.removeEventListener("abort", stop);
      stop();
    }
  }
  throw new StapleError("unavailable", "Too many GitHub redirects. Check the source.");
}

export async function downloadPlugin(input: GitHubSource, network: PluginNetwork = {}) {
  const source = githubSourceSchema.parse(input);
  const base = "repos/" + source.owner + "/" + source.repo + "/";
  async function metadata<T>(endpoint: string, schema: z.ZodType<T>): Promise<T> {
    const bytes = await read(base + endpoint, false, network);
    try { return schema.parse(JSON.parse(bytes.toString("utf8"))); }
    catch { throw new StapleError("validation", "GitHub returned invalid plugin metadata. Check the tag and release."); }
  }
  let commit = source.ref;
  let releaseId: number | undefined;
  let assetId: number | undefined;
  try {
    if (!commitPattern.test(commit)) {
      let target;
      try { target = (await metadata("git/ref/tags/" + source.ref, object)).object; }
      catch (e) {
        if (e instanceof StapleError && e.code === "not_found")
          throw new StapleError("not_found", "GitHub tag unavailable. Use a tag or full commit instead of a branch. For private repositories, run gh auth login.");
        throw e;
      }
      for (let depth = 0; target.type === "tag"; depth++) {
        if (depth >= 5) throw new StapleError("validation", "Too many nested GitHub tags. Use a full commit.");
        target = (await metadata("git/tags/" + target.sha, object)).object;
      }
      commit = target.sha;
      try {
        const info = await metadata("releases/tags/" + source.ref, release);
        if (info.tag_name !== source.ref) throw new StapleError("validation", "GitHub returned a different release. Check the tag.");
        releaseId = info.id;
        assetId = info.assets.find(a => a.name === "staple-plugin.tgz")?.id;
      } catch (e) {
        if (!(e instanceof StapleError && e.code === "not_found")) throw e;
      }
    }
    const endpoint = assetId ? "releases/assets/" + assetId : "tarball/" + commit;
    const bytes = await read(base + endpoint, true, network);
    return { bytes, stripRoot: !assetId, source: { ...source, commit, releaseId, assetId } };
  } catch (e) {
    if (e instanceof StapleError) throw e;
    throw new StapleError("offline", "Cannot reach GitHub. Check the network and try again.");
  }
}
