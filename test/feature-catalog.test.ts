import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { LAB_FLAGS, isActiveLabFlag } from "../src/core/labs-registry.js";
import {
  ALL_SURFACES,
  EXCLUDED_FEATURES,
  FEATURES,
  MAX_FEATURES_PER_PILLAR,
  PILLARS,
  featureScore,
  featureTier,
} from "../src/core/feature-catalog.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DOCS_DIR = path.join(REPO_ROOT, "docs");

describe("feature catalog drift checks", () => {
  it("uses unique ids, valid pillars, valid surfaces, and existing docs links", () => {
    const pillarIds = new Set(PILLARS.map((p) => p.id));
    const seenIds = new Set<string>();

    for (const feature of FEATURES) {
      expect(seenIds.has(feature.id), `duplicate feature id "${feature.id}"`).toBe(false);
      seenIds.add(feature.id);

      expect(pillarIds.has(feature.pillar), `"${feature.id}" uses unknown pillar "${feature.pillar}"`).toBe(true);
      expect(feature.name.trim().length, `"${feature.id}" needs a name`).toBeGreaterThan(0);
      expect(feature.summary.trim().length, `"${feature.id}" needs a summary`).toBeGreaterThan(0);
      expect(feature.surfaces.length, `"${feature.id}" needs at least one surface`).toBeGreaterThan(0);
      for (const surface of feature.surfaces) {
        expect(ALL_SURFACES).toContain(surface);
      }

      expect(feature.doc.startsWith("/docs/"), `"${feature.id}" doc must start with /docs/`).toBe(true);
      const slug = feature.doc.replace(/^\/docs\//, "").split("#")[0];
      const docFile = path.join(DOCS_DIR, `${slug}.md`);
      expect(fs.existsSync(docFile), `"${feature.id}" points to missing doc ${docFile}`).toBe(true);
    }
  });

  it("offers both device setup and server setup in the shipped Sync guides", () => {
    const guides = FEATURES.filter((feature) => feature.status === "shipped" && feature.surfaces.includes("Sync"))
      .map((feature) => feature.doc);
    expect(guides).toEqual(expect.arrayContaining(["/docs/cloud-sync", "/docs/self-hosting"]));
  });

  it("gives every shipped feature a guide of its own", () => {
    const guides = new Map<string, string>();
    for (const feature of FEATURES.filter((f) => f.status === "shipped")) {
      const other = guides.get(feature.doc);
      expect(
        other,
        `"${feature.id}" and "${other}" both link to ${feature.doc}; a feature that shipped needs its own guide, not the one it borrowed while it was coming next`,
      ).toBeUndefined();
      guides.set(feature.doc, feature.id);
    }
  });

  it("enforces the F·C·I admission bar and anti-bloat pillar cap", () => {
    for (const feature of FEATURES) {
      const { fundamentals, cohesion, importance } = feature.scores;
      for (const value of [fundamentals, cohesion, importance]) {
        expect([1, 2, 3]).toContain(value);
      }
      expect(
        featureTier(feature.scores),
        `"${feature.id}" scored ${featureScore(feature.scores)}/9 (below admission bar of 6); move to EXCLUDED_FEATURES`,
      ).not.toBe("excluded");
    }

    for (const excluded of EXCLUDED_FEATURES) {
      expect(
        featureTier(excluded.scores),
        `excluded "${excluded.ref}" scored ${featureScore(excluded.scores)}/9 (passes admission bar); review whether it belongs in FEATURES`,
      ).toBe("excluded");
      expect(excluded.reason.trim().length, `excluded "${excluded.ref}" needs a reason`).toBeGreaterThan(0);
    }

    for (const pillar of PILLARS) {
      const count = FEATURES.filter((f) => f.pillar === pillar.id).length;
      expect(
        count,
        `pillar "${pillar.id}" has ${count} entries (cap is ${MAX_FEATURES_PER_PILLAR}); prune or merge before adding more`,
      ).toBeLessThanOrEqual(MAX_FEATURES_PER_PILLAR);
    }
  });

  it("stays in sync with active Labs flags in src/core/labs-registry.ts", () => {
    const activeFlags = new Map(LAB_FLAGS.filter(isActiveLabFlag).map((flag) => [flag.id, flag]));
    const catalogedLabFlags = new Set<string>();

    for (const feature of FEATURES) {
      if (feature.status === "labs") {
        expect(feature.labFlag, `Labs feature "${feature.id}" must declare labFlag`).toBeTruthy();
        const flag = activeFlags.get(feature.labFlag!);
        expect(
          flag,
          `Labs feature "${feature.id}" references "${feature.labFlag}", which is no longer an active experiment in labs-registry.ts — promote to "shipped" or remove it`,
        ).toBeDefined();
        catalogedLabFlags.add(feature.labFlag!);
      } else {
        expect(feature.labFlag, `Non-Labs feature "${feature.id}" must not carry labFlag`).toBeUndefined();
      }
    }

    const excludedLabFlags = new Set(EXCLUDED_FEATURES.map((e) => e.labFlag).filter((v): v is string => Boolean(v)));

    for (const flagId of activeFlags.keys()) {
      expect(
        catalogedLabFlags.has(flagId) || excludedLabFlags.has(flagId),
        `Active Lab flag "${flagId}" is missing from src/core/feature-catalog.ts — add it to FEATURES or EXCLUDED_FEATURES`,
      ).toBe(true);
    }
  });
});
