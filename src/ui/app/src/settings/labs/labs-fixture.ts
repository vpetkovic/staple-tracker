/**
 * Invented experiments and workspaces for the Labs tests. Nothing here is a shipped flag.
 */
import type { LabFlagReport, LabsMembers, LabsReport, LabsWorkspaceReport } from "@/lib/types";

export const NOW = new Date("2026-12-10T12:00:00.000Z");

export function flag(over: Partial<LabFlagReport> & { id: string }): LabFlagReport {
  return {
    scope: "workspace",
    stage: "experimental",
    stored: null,
    effective: false,
    source: "default",
    title: `Fixture ${over.id}`,
    summary: `What ${over.id} is, in one sentence.`,
    whenOn: `The ${over.id} surface shows.`,
    whenOff: `The ${over.id} surface hides; everything it made is kept.`,
    surfaces: ["ui", "cli"],
    takesEffect: "immediately",
    requires: [],
    since: "0.5.0",
    command: `staple labs on|off ${over.id} --person`,
    ...over,
  };
}

export const SOLO: LabsMembers = { shared: false, names: [], count: 0, devices: null };
export const OWN_DEVICES: LabsMembers = { shared: false, names: ["ada"], count: 1, devices: 2 };
export const SHARED: LabsMembers = { shared: true, names: ["ada", "kim", "lee"], count: 3, devices: 5 };

export function workspace(slug: string, flags: LabFlagReport[], members: LabsMembers = SOLO, prefix = slug.slice(0, 3).toUpperCase()): LabsWorkspaceReport {
  return { slug, prefix, members, flags: flags.map((f) => ({ ...f, ws: slug })) };
}

export function report(over: Partial<LabsReport> = {}): LabsReport {
  return {
    computer: { name: "studio", flags: [] },
    release: "0.5.2",
    workspaces: [],
    env: { overrides: [], ignored: [] },
    noLongerExperiments: [],
    ...over,
  };
}
