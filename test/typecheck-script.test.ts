import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeProjectFingerprint } from "../scripts/typecheck.mjs";
import { removeDir, tempDir } from "./fixtures/characterize-support.js";

describe("typecheck script input fingerprinting", () => {
  it("invalidates when an included file or a transitive tsbuildinfo file changes", () => {
    const root = tempDir("typecheck-fp");
    try {
      mkdirSync(join(root, "src", "ui", "app", "src"), { recursive: true });
      mkdirSync(join(root, "src", "core"), { recursive: true });
      mkdirSync(join(root, ".cache", "typecheck"), { recursive: true });

      writeFileSync(join(root, "package-lock.json"), "{}");
      writeFileSync(join(root, "src", "ui", "app", "tsconfig.json"), "{}");
      const uiFile = join(root, "src", "ui", "app", "src", "App.tsx");
      const coreFile = join(root, "src", "core", "shared.ts");
      writeFileSync(uiFile, "export const x = 1;\n");
      writeFileSync(coreFile, "export const y = 2;\n");

      const buildInfo = join(root, ".cache", "typecheck", "ui-app.tsbuildinfo");
      writeFileSync(
        buildInfo,
        JSON.stringify({
          program: {
            fileNames: ["../../src/ui/app/src/App.tsx", "../../src/core/shared.ts"],
          },
        }),
      );

      const project = {
        name: "ui-app",
        configFile: "src/ui/app/tsconfig.json",
        includeRoots: ["src/ui/app/src"],
        excludePrefixes: [],
      };

      const fp1 = computeProjectFingerprint(root, project, buildInfo);
      const fp2 = computeProjectFingerprint(root, project, buildInfo);
      expect(fp1).toBeTruthy();
      expect(fp2).toBe(fp1);

      // Editing a transitive cross-project import invalidates the fingerprint.
      writeFileSync(coreFile, "export const y = 3;\n");
      const future = new Date(Date.now() + 5_000);
      utimesSync(coreFile, future, future);
      const fp3 = computeProjectFingerprint(root, project, buildInfo);
      expect(fp3).not.toBe(fp1);

      // Adding a new file under includeRoots invalidates the fingerprint.
      writeFileSync(join(root, "src", "ui", "app", "src", "New.tsx"), "export const z = 4;\n");
      const fp4 = computeProjectFingerprint(root, project, buildInfo);
      expect(fp4).not.toBe(fp3);
    } finally {
      removeDir(root);
    }
  });
});
