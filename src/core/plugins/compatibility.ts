import { satisfies } from "semver";
import { z } from "zod/v4";
import type { PluginManifest } from "./manifest.js";

export const PROTOCOL_MAJOR = 1;
export const PROTOCOL_MINOR = 0;
export const PROTOCOL_VERSION = PROTOCOL_MAJOR + "." + PROTOCOL_MINOR;
export const protocolVersionSchema = z.string().regex(/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/);
export const HOST_METHODS = [
  "task.read", "task.list", "document.read", "comment.add", "document.put", "state.get", "state.put",
] as const;
export type Capability = typeof HOST_METHODS[number];

export interface PluginHost {
  platform: string;
  nodeVersion: string;
  protocolVersion?: string;
  capabilities?: readonly Capability[];
}
export type Compatibility = { compatible: true; version: string } | { compatible: false; reasons: string[] };

export function checkCompatibility(manifest: PluginManifest, host: PluginHost): Compatibility {
  const { api, platforms, runtime } = manifest;
  const protocol = protocolVersionSchema.parse(host.protocolVersion ?? PROTOCOL_VERSION);
  const [major, minor] = protocol.split(".");
  const [required, first] = api.min.split(".");
  const reasons: string[] = [];
  if (major !== required || Number(first) > Number(minor))
    reasons.push("Use a host supporting plugin API " + api.min + ". This host supports " + major + ".0 through " + protocol + ".");
  if (platforms && !platforms.some(p => p === host.platform))
    reasons.push("Use a supported platform (" + platforms.join(", ") + ").");
  if (!satisfies(host.nodeVersion, ">=" + runtime.minVersion))
    reasons.push("Use Node " + runtime.minVersion + " or later.");
  for (const { name } of manifest.capabilities) {
    if (!(host.capabilities ?? HOST_METHODS).includes(name)) reasons.push("Use a host supporting " + name + ".");
  }
  if (reasons.length) return { compatible: false, reasons };
  const last = api.max?.split(".")[1] ?? minor;
  return { compatible: true, version: major + "." + Math.min(Number(last), Number(minor)) };
}
