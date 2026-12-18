import { describe, expect, it } from "vitest";
import {
  DEFAULT_ANTHROPIC_EFFORT,
  DEFAULT_ANTHROPIC_MODEL,
  assembleReleaseNotes,
  buildReleaseHeader,
  buildSummaryInput,
  countContributors,
  effectiveCommitTitle,
  extractPullRequestNumber,
  findPreviousStableTag,
  formatReleaseSummary,
  parseAnthropicHighlights,
  trimPullRequestBody,
  type PullRequestInfo,
  type ReleaseCommit,
} from "../scripts/generate-release-notes.mjs";

describe("release notes generation", () => {
  it("defaults to Claude Sonnet 5.5 at medium effort", () => {
    expect(DEFAULT_ANTHROPIC_MODEL).toBe("claude-sonnet-5-5");
    expect(DEFAULT_ANTHROPIC_EFFORT).toBe("medium");
  });

  it("extracts PR numbers from both squash commits and GitHub merge commits", () => {
    expect(extractPullRequestNumber("feat(mcp): close CLI parity gaps (#402)")).toBe(402);
    expect(
      extractPullRequestNumber("Merge pull request #403 from vpetkovic/feature/389-selective"),
    ).toBe(403);
    expect(extractPullRequestNumber("chore: direct commit without PR")).toBeUndefined();
  });

  it("substitutes PR title for merge commits while keeping squash commit subjects", () => {
    const prs = new Map<number, PullRequestInfo>([
      [
        403,
        {
          title: "feat(review): selective approval recall",
          body: "Allows recalling individual approvals.",
          additions: 120,
          deletions: 15,
          changedFiles: 4,
          author: { __typename: "User", login: "vpetkovic", name: "Vlad" },
        },
      ],
      [
        402,
        {
          title: "PR title that should not overwrite squash subject",
          body: "",
          additions: 10,
          deletions: 2,
          changedFiles: 1,
          author: { __typename: "User", login: "vpetkovic", name: "Vlad" },
        },
      ],
    ]);

    expect(
      effectiveCommitTitle(
        { subject: "Merge pull request #403 from vpetkovic/feature/389", authorName: "Vlad" },
        prs,
      ),
    ).toBe("feat(review): selective approval recall");

    expect(
      effectiveCommitTitle(
        { subject: "feat(mcp): close CLI parity gaps (#402)", authorName: "Vlad" },
        prs,
      ),
    ).toBe("feat(mcp): close CLI parity gaps (#402)");
  });

  it("finds the highest stable tag strictly below the current tag", () => {
    const tags = [
      "v0.1.0",
      "v0.4.0",
      "v0.4.1",
      "v0.5.0",
      "v0.6.0",
      "v0.7.0-nightly.20261218.0",
      "v0.10.0",
    ];
    expect(findPreviousStableTag(tags, "v0.6.0")).toBe("v0.5.0");
    expect(findPreviousStableTag(tags, "v0.10.0")).toBe("v0.6.0");
    expect(findPreviousStableTag(tags, "v0.1.0")).toBeNull();
    expect(findPreviousStableTag(tags, "not-a-tag")).toBeNull();
  });

  it("strips verification/screenshot sections, markdown tables, images, and truncates safely", () => {
    const body = [
      "## Summary",
      "Adds offline sync conflict recovery for restored devices.",
      "![screenshot](https://example.com/img.png)",
      "| col | val |",
      "| --- | --- |",
      "<details><summary>Debug</summary></details>",
      "",
      "## Verification",
      "Ran vitest and checked manually.",
    ].join("\n");

    expect(trimPullRequestBody(body)).toBe(
      "Adds offline sync conflict recovery for restored devices.",
    );

    // Ensure truncation never leaves a lone high surrogate at the boundary.
    const emojiBody = `${"a".repeat(10)}🚀tail`;
    const trimmed = trimPullRequestBody(emojiBody, 11);
    expect(trimmed).toBe("aaaaaaaaaa...");
    expect(/[\uD800-\uDBFF]$/.test(trimmed.slice(0, -3))).toBe(false);
  });

  it("builds numbered summary input with PR diff stats and trimmed prose", () => {
    const commits: ReleaseCommit[] = [
      { subject: "Merge pull request #403 from vpetkovic/feat", authorName: "Vlad" },
      { subject: "fix(ui): avoid duplicate PR rows", authorName: "Vlad" },
    ];
    const prs = new Map<number, PullRequestInfo>([
      [
        403,
        {
          title: "feat(review): selective approval recall",
          body: "Recalls individual approvals without clearing other reviewers.\n\n## Test plan\n- vitest",
          additions: 80,
          deletions: 12,
          changedFiles: 3,
          author: { __typename: "User", login: "vpetkovic", name: "Vlad" },
        },
      ],
    ]);

    expect(buildSummaryInput(commits, prs)).toBe(
      [
        "[1] feat(review): selective approval recall [+80 -12, 3 files]",
        "  > Recalls individual approvals without clearing other reviewers.",
        "[2] fix(ui): avoid duplicate PR rows",
      ].join("\n"),
    );
  });

  it("counts unique human contributors across PRs and direct commits while excluding bots", () => {
    const commits: ReleaseCommit[] = [
      { subject: "feat: one (#1)", authorName: "Vlad Petkovic" },
      { subject: "fix: two (#2)", authorName: "dependabot[bot]" },
      { subject: "chore: direct push", authorName: "Vlad Petkovic" },
      { subject: "fix: direct from alice", authorName: "Alice" },
    ];
    const prs = new Map<number, PullRequestInfo>([
      [
        1,
        {
          body: "",
          additions: 1,
          deletions: 0,
          changedFiles: 1,
          author: { __typename: "User", login: "vpetkovic", name: "Vlad Petkovic" },
        },
      ],
      [
        2,
        {
          body: "",
          additions: 1,
          deletions: 1,
          changedFiles: 1,
          author: { __typename: "Bot", login: "dependabot[bot]", name: null },
        },
      ],
    ]);

    expect(countContributors(commits, prs)).toBe(2);
    expect(buildReleaseHeader("0.7.0", 4, 2)).toBe("**v0.7.0** · 4 changes from 2 contributors");
    expect(buildReleaseHeader("v0.7.0", 1, 1)).toBe("**v0.7.0** · 1 change from 1 contributor");
  });

  it("formats highlights, validates commit references, and counts remaining fix/perf commits", () => {
    const commits: ReleaseCommit[] = [
      { subject: "feat(catchup): add catchup briefing (#407)", authorName: "Vlad" },
      { subject: "fix(ui): fix stale saved PRs (#404)", authorName: "Vlad" },
      { subject: "perf(core): cache prepared queries (#405)", authorName: "Vlad" },
      { subject: "docs: update README (#406)", authorName: "Vlad" },
    ];

    const summary = formatReleaseSummary(commits, [
      {
        label: "Catch-up briefings.",
        detail: "Summarize merged pull requests and recent workspace activity from the CLI or MCP.",
        commits: [1],
      },
    ]);

    expect(summary).toBe(
      [
        "- **Catch-up briefings.** Summarize merged pull requests and recent workspace activity from the CLI or MCP.",
        "",
        "### Plus 2 more bug fixes and performance improvements.",
      ].join("\n"),
    );

    // Rejects out-of-range commit numbers so hallucinated citations fall back safely.
    expect(
      formatReleaseSummary(commits, [
        { label: "Hallucinated", detail: "Bad commit id.", commits: [99] },
      ]),
    ).toBeNull();
  });

  it("parses Anthropic tool_use responses and rejects truncated responses", () => {
    const valid = parseAnthropicHighlights({
      stop_reason: "tool_use",
      content: [
        {
          type: "tool_use",
          name: "publish_release_highlights",
          input: {
            highlights: [{ label: "Ticket holds", detail: "Pause active tickets.", commits: [1] }],
          },
        },
      ],
    });
    expect(valid).toEqual([
      { label: "Ticket holds", detail: "Pause active tickets.", commits: [1] },
    ]);

    expect(
      parseAnthropicHighlights({
        stop_reason: "max_tokens",
        content: [
          {
            type: "tool_use",
            name: "publish_release_highlights",
            input: { highlights: [] },
          },
        ],
      }),
    ).toBeNull();
  });

  it("assembles header, summary, and folded GitHub changelog", () => {
    const output = assembleReleaseNotes(
      "**v0.7.0** · 3 changes from 1 contributor",
      "- **Ticket holds.** Pause active tickets without losing assignment.",
      "## What's Changed\n* feat: ticket holds by @vpetkovic in #400",
    );

    expect(output).toContain("**v0.7.0** · 3 changes from 1 contributor");
    expect(output).toContain("- **Ticket holds.** Pause active tickets without losing assignment.");
    expect(output).toContain("<details>\n<summary>Full changelog</summary>");
    expect(output).toContain("## What's Changed");
  });
});
