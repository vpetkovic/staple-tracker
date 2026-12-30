export const PLUGIN_LIMITS = Object.freeze({
  manifestBytes: 256 * 1024,
  messageBytes: 1024 * 1024,
  stateBytes: 1024 * 1024,
  archiveBytes: 20 * 1024 * 1024,
  extractedBytes: 50 * 1024 * 1024,
  archiveFiles: 5000,
  startupMs: 10_000,
  requestMs: 30_000,
  shutdownMs: 5000,
  eventFailures: 5,
  inFlightPerSubscription: 1,
  pluginId: 32,
  contributionName: 32,
  documentKey: 64,
  contributionsPerType: 32,
  fields: 64,
  options: 64,
  fieldKey: 64,
  pattern: 128,
  envVar: 128,
  label: 128,
  description: 1024,
  text: 4096,
  body: 256 * 1024,
  id: 256,
  url: 2048,
  path: 512,
  args: 32,
  page: 100,
  cursor: 4096,
  jsonDepth: 32,
});

/** Task titles are unbounded in the workspace. Keep a whole UTF-16 prefix on the wire. */
export function pluginTitle(title: string): string {
  return title.slice(0, PLUGIN_LIMITS.text).replace(/[\ud800-\udbff]$/, "");
}
