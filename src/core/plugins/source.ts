import { statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod/v4";
import { StapleError } from "../types.js";

export const commitPattern = /^[0-9a-f]{40}$/;
const owner = z.string().max(39).regex(/^[a-z0-9][a-z0-9-]*$/i);
const repo = z.string().max(100).regex(/^[a-z0-9_-][a-z0-9_.-]*$/i);
const ref = z.string().max(256).regex(/^[a-z0-9_+.-]+(?:\/[a-z0-9_+.-]+)*$/i)
  .refine(r => !r.startsWith("refs/") && !r.includes("..") && !r.split("/").includes(".") &&
    !(/^[a-f0-9]{4,}$/i.test(r) && !commitPattern.test(r)));
export const githubSourceSchema = z.strictObject({ kind: z.literal("github"), owner, repo, ref });
export const localSourceSchema = z.strictObject({ kind: z.literal("local"), path: z.string().refine(path =>
  isAbsolute(path) || (path.startsWith("@home/") && path.slice(6).split("/").every(p => p && p !== "." && p !== ".." && !p.includes("\\")))) });
export type GitHubSource = z.infer<typeof githubSourceSchema>;
export type PluginSource = GitHubSource | z.infer<typeof localSourceSchema>;

export function parsePluginSource(value: string): PluginSource {
  if (value.startsWith("github:")) {
    const match = /^github:([^/]+)\/([^/@]+)@(.+)$/.exec(value);
    const revision = match?.[3];
    const parsed = githubSourceSchema.safeParse({ kind: "github", owner: match?.[1], repo: match?.[2],
      ref: revision && commitPattern.test(revision.toLowerCase()) ? revision.toLowerCase() : revision });
    if (parsed.success) return parsed.data;
    throw new StapleError("validation", "Use github:owner/repo@tag or a full 40-character commit. GitHub Enterprise and branches are unsupported.");
  }
  if (value && !value.includes("://") && !value.includes("\0")) {
    const path = resolve(value);
    if (statSync(path, { throwIfNoEntry: false })?.isDirectory()) return { kind: "local", path };
  }
  throw new StapleError("validation", "Choose a local directory or github:owner/repo@tag. Do not include credentials or a URL.");
}
