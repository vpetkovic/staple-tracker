/**
 * A base64 evidence document as task details first draws it.
 *
 * Static render, like tabs.test.tsx: no effects run, so no bytes are fetched.
 * What it pins is the verdict a reader meets. A verified document says so and
 * offers a download. A mismatch is an alert that names the problem, and it never
 * gets an image.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DocumentEvidence } from "@/lib/types";
import { DocumentDiff, wordPieces } from "../DocumentDiff";
import { diffBodies } from "../diff";
import { EvidenceDocument, evidencePartnerKey, evidenceSide } from "./EvidenceDocument";

const verified: DocumentEvidence = {
  status: "verified",
  declaredMediaType: "image/png",
  declaredSha256: "a".repeat(64),
  mediaType: "image/png",
  sha256: "a".repeat(64),
  size: 94398,
  problem: null,
  filename: "evidence-before.png",
};

function draw(evidence: DocumentEvidence, partner: { key: string; name: string } | null = null, docKey = "evidence-before-png"): string {
  return renderToStaticMarkup(
    <EvidenceDocument
      workspace="ai-inbox-supabase"
      issueRef="AII-2"
      docKey={docKey}
      revision={1}
      evidence={evidence}
      name="Evidence before png"
      body={"# AII-2 BEFORE screenshot\n\nMedia type: image/png\n"}
      partner={partner}
    />,
  );
}

describe("EvidenceDocument", () => {
  it("says a verified file is verified and offers it, with the raw text folded away", () => {
    const html = draw(verified);
    expect(html).toContain('data-evidence-document="verified"');
    expect(html).toContain("SHA-256 verified");
    expect(html).toContain("Download");
    expect(html).not.toContain('role="alert"');
    expect(html).toMatch(/<details[^>]*>.*Raw document text/s);
    expect(html).not.toMatch(/<details[^>]*open/);
  });

  it("flags a mismatch, names the problem, and draws no image", () => {
    const html = draw({
      ...verified,
      status: "sha256_mismatch",
      sha256: "b".repeat(64),
      problem: "The bytes hash to bbbb, not the SHA-256 this document claims.",
    });
    expect(html).toContain('data-evidence-document="sha256_mismatch"');
    expect(html).toContain('role="alert"');
    expect(html).toContain("Not verified");
    expect(html).toContain("The bytes hash to bbbb");
    expect(html).not.toContain("SHA-256 verified");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("Download");
  });
});

describe("EvidenceDocument as a pair", () => {
  it("finds the other side of a before/after pair only when the issue has it", () => {
    const keys = ["evidence-before-png", "evidence-after-png", "notes"];
    expect(evidenceSide("evidence-before-png")).toBe("before");
    expect(evidenceSide("evidence-after-png")).toBe("after");
    expect(evidenceSide("notes")).toBeNull();
    expect(evidenceSide("beforehand")).toBeNull();
    expect(evidencePartnerKey("evidence-before-png", keys)).toBe("evidence-after-png");
    expect(evidencePartnerKey("evidence-after-png", keys)).toBe("evidence-before-png");
    expect(evidencePartnerKey("evidence-before-png", ["evidence-before-png"])).toBeNull();
    expect(evidencePartnerKey("notes", keys)).toBeNull();
  });

  it("draws a verified file with its partner in one pair, Before first, each captioned", () => {
    const html = draw(verified, { key: "evidence-after-png", name: "Evidence after png" });
    expect(html).toContain("data-evidence-pair");
    // The partner's document is read once mounted; until then its frame is reserved.
    expect(html.indexOf('data-evidence-figure="before"')).toBeLessThan(html.indexOf("data-evidence-partner-pending"));
    expect(html).toMatch(/<figcaption[^>]*>.*Before.*evidence-before\.png.*92 KiB/s);

    const after = draw({ ...verified, filename: "evidence-after.png" }, { key: "evidence-before-png", name: "Evidence before png" }, "evidence-after-png");
    expect(after.indexOf("data-evidence-partner-pending")).toBeLessThan(after.indexOf('data-evidence-figure="after"'));
  });

  it("draws a lone file as one figure with no pair, and never pairs an unverified one", () => {
    const lone = draw(verified);
    expect(lone).not.toContain("data-evidence-pair");
    expect(lone).toContain('data-evidence-figure=""');
    const bad = draw({ ...verified, status: "type_mismatch", problem: "It is not a PNG." }, { key: "evidence-after-png", name: "after" });
    expect(bad).not.toContain("data-evidence-pair");
    expect(bad).not.toContain("data-evidence-figure");
  });
});

/*
 * The revision diff the Documents tab draws in History. Kept beside the evidence document because
 * both are the Documents tab's presentation and neither has a markup test of its own.
 */
describe("DocumentDiff", () => {
  const diffOf = (before: string, after: string) =>
    renderToStaticMarkup(<DocumentDiff diff={diffBodies(before, after)} fromLabel="Revision 2" toLabel="Revision 3" />);

  it("marks the words that changed inside a changed line, in one column by default", () => {
    const html = diffOf("Evidence is optional for single verify.\n", "Evidence is required for single verify.\n");
    expect(html).toContain('data-diff-layout="unified"');
    expect(html).toMatch(/<mark data-diff-word="remove"[^>]*>optional<\/mark>/);
    expect(html).toMatch(/<mark data-diff-word="add"[^>]*>required<\/mark>/);
    expect(html).not.toMatch(/<mark[^>]*>Evidence/);
    expect(html).toContain("1 line added, 1 removed");
  });

  it("leaves a wholly rewritten line to its wash, with no marks", () => {
    expect(wordPieces("alpha beta", "gamma delta")).toBeNull();
    const html = diffOf("alpha beta\n", "gamma delta\n");
    expect(html).not.toContain("<mark");
    expect(html).toContain('data-diff-line="remove"');
    expect(html).toContain('data-diff-line="add"');
  });

  it("folds long unchanged runs into one quiet row and says two identical revisions are the same", () => {
    const lines = Array.from({ length: 20 }, (_, n) => `line ${n}`);
    const html = diffOf(`${lines.join("\n")}\nold\n`, `${lines.join("\n")}\nnew\n`);
    expect(html).toMatch(/data-diff-skip="17"[^>]*>17 unchanged lines</);
    expect(diffOf("same\n", "same\n")).toContain("Revision 2 and Revision 3 are the same.");
  });

  it("offers side by side only where the diff is wide enough, by a container query", () => {
    const html = diffOf("a b\n", "a c\n");
    expect(html).toMatch(/aria-label="Diff layout" class="[^"]*@max-\[36rem\]\/diff:hidden/);
  });
});
