export const AREAS: readonly ["CLI", "MCP", "Web UI", "Plan", "Queue", "Autopilot", "Sync", "Updates", "Integrations", "Analytics", "Core"];
export const DOCS_ORIGIN: string;
export interface ReleaseNotes {
  version: string;
  date: string;
  highlights: Array<{ area: typeof AREAS[number]; title: string; summary: string; docsPath?: string }>;
  manualActions: Array<{ title: string; detail: string; command?: string }>;
}
export function parseReleaseNotes(source: string, expectedVersion?: string): ReleaseNotes;
export function renderReleaseNotes(notes: ReleaseNotes): string;
export function plain(value: unknown, field: string, limit: number): string;
export function validateDocsPath(path: unknown): string;
