import { z } from "zod/v4";
import { PLUGIN_LIMITS as limits } from "./limits.js";

export const RESERVED_PUBLISHERS = [
  "staple", "core", "github", "linear", "azure_devops", "azure-devops", "clickup", "monday", "jira",
] as const;

const part = "[a-z0-9]+(?:-[a-z0-9]+)*";
export const contributionNameSchema = z.string().max(limits.contributionName).regex(new RegExp("^" + part + "$"));
export const pluginIdSchema = z.string().max(limits.pluginId)
  .regex(new RegExp("^" + part + "\\." + part + "$"), "Use a lowercase publisher.name id.")
  .refine(id => !RESERVED_PUBLISHERS.some(p => id.startsWith(p + ".")), "Choose a non-reserved publisher.");

export const providerIdSchema = z.string().max(limits.pluginId + 1 + limits.contributionName)
  .regex(new RegExp("^" + part + "\\." + part + "/" + part + "$"))
  .refine(value => {
    const [plugin, provider] = value.split("/");
    return pluginIdSchema.safeParse(plugin).success && contributionNameSchema.safeParse(provider).success;
  }, "Use a plugin id and provider name separated by a slash.");

export function providerId(pluginId: string, name: string): string {
  return providerIdSchema.parse(pluginId + "/" + name);
}

export const documentKeySchema = z.string().max(limits.documentKey).regex(/^[a-z0-9._-]+$/);

export function pluginDocumentKey(pluginId: string, name: string): string {
  return documentKeySchema.parse("plugin." + pluginIdSchema.parse(pluginId) + "." + documentKeySchema.parse(name));
}
