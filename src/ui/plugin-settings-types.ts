/** The browser only receives display data. Never send activation or connection records. */
export type PluginStatus = "on" | "limited access" | "off" | "needs setup" | "changed since approval" | "not compatible" | "damaged" | "paused after failures";

export interface PluginScope {
  ws: string | null;
  state: PluginStatus;
  access: string[];
  variables: { name: string; set: boolean }[];
  paused: string[];
  pending: string[];
}

export interface PluginRow {
  id: string;
  validId: boolean;
  name: string;
  version?: string;
  source?: string;
  previous?: string;
  problem?: string;
  failure?: PluginStatus;
  commands: { name: string; title: string }[];
  subscriptions: { name: string; events: string[] }[];
  services: string[];
  requests: { name: string; reason: string }[];
  required: string[];
  scopes: PluginScope[];
}
