import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseReleaseNotes, renderReleaseNotes } from "../src/core/updates/release-notes.mjs";
import { removeDir, tempDir } from "./fixtures/characterize-support.js";

const header = "---\nversion: 1.2.3\ndate: 2028-02-29\n---\n";
const highlight = "\n## CLI | Faster startup\n\nOpen projects faster.\n";
const notes = header + highlight;

describe("structured release notes", () => {
  it("parses the shipped example and checks the file version", () => {
    const example = readFileSync("release-notes/0.6.0.md", "utf8");
    const parsed = parseReleaseNotes(example, "0.6.0");
    expect(parsed.version).toBe("0.6.0");
    expect(parsed.manualActions).toEqual([]);
    expect(parsed.highlights.length).toBeGreaterThan(0);
    expect(() => parseReleaseNotes(example, "0.6.1")).toThrow(/version/);
  });

  it("renders highlights, site links and operator actions without leaking frontmatter", () => {
    const source = notes + "Docs: /docs/cli#start\n\n## Manual actions\n\n### Upgrade Worker\nDeploy before syncing.\nCommand: bun run deploy\n\n### Restart\nRestart your clients.\n";
    const parsed = parseReleaseNotes(source.replaceAll("\n", "\r\n"));
    expect(parsed.manualActions).toEqual([
      { title: "Upgrade Worker", detail: "Deploy before syncing.", command: "bun run deploy" },
      { title: "Restart", detail: "Restart your clients." },
    ]);
    expect(parsed.highlights).toEqual([
      { area: "CLI", title: "Faster startup", summary: "Open projects faster.", docsPath: "/docs/cli#start" },
    ]);
    const body = renderReleaseNotes(parsed);
    expect(body).toContain("<!-- manual-release-notes -->");
    expect(body).toContain("https://vpetkovic.github.io/staple-tracker/docs/cli#start");
    expect(body).toContain("Faster startup");
    expect(body).toContain("Deploy before syncing.");
    expect(body).toContain("bun run deploy");
    expect(body).not.toContain("version:");
  });

  it("accepts the inclusive limits", () => {
    const block = highlight.replace("Faster startup", "a".repeat(60)).replace("Open projects faster.", "b".repeat(160));
    expect(parseReleaseNotes(header + block.repeat(5)).highlights).toHaveLength(5);
  });

  it.each([
    header, header + highlight.repeat(6), highlight, notes.replace("1.2.3", "01.2.3"),
    notes.replace("2028", "2027"), notes.replace("CLI", "Other"), notes.replace("startup", "startup."),
    notes.replace("Faster startup", ""), notes.replace("Faster startup", "a".repeat(61)),
    notes.replace("Faster startup", "[Read](https://example.org)"), notes.replace("Faster startup", "<b>Faster</b>"),
    notes.replace("Open projects faster.", ""), notes.replace("Open projects faster.", "a".repeat(161)),
    notes.replace("Open projects faster.", "<img src=x>"), notes.replace("date:", "derived: true\ndate:"),
    notes + "\n## Manual actions\n### A title alone\n", notes + "\n## Manual actions\n### A\n<script>\n",
  ])("rejects invalid notes %#", (source) => {
    expect(() => parseReleaseNotes(source)).toThrow();
  });

  it.each(["//example.org", "https://example.org", "docs", "/../x", "/%2e%2E/x", "/%2fhost", "/\\host", "/x) [click](url)"])(
    "rejects unsafe docs path %s", (path) => {
      expect(() => parseReleaseNotes(notes + "Docs: " + path)).toThrow();
    },
  );

  it("validates before rendering and fails when a stable file is missing", () => {
    const validate = (v: string) => spawnSync(process.execPath, ["scripts/validate-release-notes.mjs", v, "--render"], { encoding: "utf8" });
    expect(validate("0.6.0").stdout).toBe(renderReleaseNotes(parseReleaseNotes(readFileSync("release-notes/0.6.0.md", "utf8"))));
    expect(validate("999.999.999").status).toBe(1);
  });

  it("validates and renders nightly release notes from an explicit --file path", () => {
    const dir = tempDir("validate-nightly-notes");
    try {
      const version = "0.7.0-nightly.20261224.0";
      const file = join(dir, "nightly.md");
      const source = `---\nversion: ${version}\ndate: 2026-12-24\n---\n\n## Updates | Show nightly highlights\n\nNightly builds include structured highlights.\n`;
      writeFileSync(file, source, "utf8");
      const ok = spawnSync(
        process.execPath,
        ["scripts/validate-release-notes.mjs", version, "--file", file, "--render"],
        { encoding: "utf8" },
      );
      expect(ok.status, ok.stderr).toBe(0);
      expect(ok.stdout).toContain("Show nightly highlights");

      const mismatch = spawnSync(
        process.execPath,
        ["scripts/validate-release-notes.mjs", "0.7.0-nightly.20261224.1", "--file", file],
        { encoding: "utf8" },
      );
      expect(mismatch.status).toBe(1);
      expect(mismatch.stderr).toContain("Expected version");
    } finally {
      removeDir(dir);
    }
  });
});
