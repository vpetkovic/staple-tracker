import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseReleaseNotes } from "../src/core/updates/release-notes.mjs";
import { removeDir, tempDir } from "./fixtures/characterize-support.js";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_ANTHROPIC_EFFORT,
  DEFAULT_ANTHROPIC_MODEL,
  assembleReleaseNotes,
  buildReleaseHeader,
  buildSummaryInput,
  countContributors,
  draftReleaseNotes,
  effectiveCommitTitle,
  extractPullRequestNumber,
  findPreviousStableTag,
  formatReleaseSummary,
  formatStructuredReleaseNotes,
  generateStructuredReleaseNotes,
  parseAnthropicHighlights,
  parseAnthropicStructuredHighlights,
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

describe("structured pre-tag drafts", () => {
  it("drafts from HEAD without a tag or API key and preserves an existing file", () => {
    const dir = tempDir("release-draft");
    try {
      const repo = join(dir, "repo");
      const script = join(process.cwd(), "scripts", "generate-release-notes.mjs");
      const git = (...args: string[]) => {
        const res = spawnSync("git", args, {
          cwd: repo,
          encoding: "utf8",
          env: {
            PATH: process.env.PATH,
            GIT_AUTHOR_NAME: "Example",
            GIT_AUTHOR_EMAIL: "example@example.com",
            GIT_COMMITTER_NAME: "Example",
            GIT_COMMITTER_EMAIL: "example@example.com",
          },
        });
        expect(res.status, res.stderr).toBe(0);
      };
      mkdirSync(repo, { recursive: true });
      git("init");
      git("commit", "--allow-empty", "-m", "chore: initial release");
      git("tag", "v0.6.0");
      git("commit", "--allow-empty", "-m", "feat(updates): show structured release highlights");

      const path = join(dir, "999.0.0.md");
      const run = () => spawnSync(process.execPath, [
        script, "--structured", "--version", "999.0.0", "--output", path,
      ], { cwd: repo, encoding: "utf8", env: { PATH: process.env.PATH } });
      const draft = run();
      expect(draft.status, draft.stderr).toBe(0);
      const source = readFileSync(path, "utf8");
      expect(parseReleaseNotes(source, "999.0.0").highlights.length).toBeGreaterThan(0);
      expect(run().stderr).toContain("EEXIST");
      expect(readFileSync(path, "utf8")).toBe(source);
    } finally {
      removeDir(dir);
    }
  });

  it("uses merge PR titles and plain, bounded commit text for up to five highlights", () => {
    const commits = [
      { subject: "Merge pull request #42 from someone/branch", authorName: "Example" },
      { subject: "fix(ui): <b>Read</b> [details](https://example.org) " + "x".repeat(200) + " (#43)", authorName: "Example" },
      ...Array.from({ length: 5 }, (_, n) => ({ subject: "feat(plan): Planning " + n, authorName: "Example" })),
    ];
    const prs = new Map([[42, { title: "feat(mcp): New views.", body: "Track your work.", author: null, additions: 1, deletions: 0, changedFiles: 1 }]]);
    const draft = draftReleaseNotes("1.2.0", commits, prs);
    const notes = parseReleaseNotes(draft, "1.2.0");
    expect(notes.highlights).toHaveLength(5);
    expect(notes.highlights[0]).toMatchObject({ area: "MCP", title: "New views", summary: "Track your work." });
    expect(notes.highlights[1]?.area).toBe("Web UI");
    expect(draft).not.toMatch(/<b>|https:|#43/);
  });

  it("parses and validates structured Anthropic highlights and rejects malformed payloads", () => {
    const valid = parseAnthropicStructuredHighlights({
      stop_reason: "tool_use",
      content: [
        {
          type: "tool_use",
          name: "publish_structured_release_notes",
          input: {
            highlights: [
              {
                area: "Updates",
                title: "Nightly highlights in What's new.",
                summary: "Nightly builds now ship plain-English summaries — no markdown `here`.",
              },
            ],
          },
        },
      ],
    });
    expect(valid).toHaveLength(1);

    const formatted = formatStructuredReleaseNotes("0.7.0-nightly.20261224.0", valid);
    expect(formatted).not.toBeNull();
    const parsed = parseReleaseNotes(formatted!, "0.7.0-nightly.20261224.0");
    expect(parsed.date).toBe("2026-12-24");
    expect(parsed.highlights).toEqual([
      {
        area: "Updates",
        title: "Nightly highlights in What's new",
        summary: "Nightly builds now ship plain-English summaries - no markdown here.",
      },
    ]);

    expect(
      parseAnthropicStructuredHighlights({
        stop_reason: "max_tokens",
        content: [
          {
            type: "tool_use",
            name: "publish_structured_release_notes",
            input: { highlights: valid },
          },
        ],
      }),
    ).toBeNull();
    expect(formatStructuredReleaseNotes("0.7.0-nightly.20261224.0", [])).toBeNull();
    expect(
      formatStructuredReleaseNotes("0.7.0-nightly.20261224.0", [
        { area: "NotAnArea", title: "Bad area", summary: "Should reject." },
      ]),
    ).toBeNull();
  });

  it("uses AI highlights when valid and falls back deterministically when key is absent, API fails, output is invalid, or range is empty", async () => {
    const version = "0.7.0-nightly.20261224.0";
    const commits: ReleaseCommit[] = [
      { subject: "feat(updates): show nightly summaries (#450)", authorName: "Vlad" },
    ];
    const logs: string[] = [];

    const aiResult = await generateStructuredReleaseNotes({
      version,
      commits,
      useAi: true,
      apiKey: "test-key",
      log: (msg) => logs.push(msg),
      summarize: async () => [
        {
          area: "Updates",
          title: "Show nightly summaries",
          summary: "What's new now displays structured highlights for nightly builds.",
        },
      ],
    });
    expect(aiResult.source).toBe("ai");
    expect(parseReleaseNotes(aiResult.markdown, version).highlights).toEqual([
      {
        area: "Updates",
        title: "Show nightly summaries",
        summary: "What's new now displays structured highlights for nightly builds.",
      },
    ]);

    const noKey = await generateStructuredReleaseNotes({
      version,
      commits,
      useAi: true,
      apiKey: "",
      log: (msg) => logs.push(msg),
      summarize: async () => {
        throw new Error("should not be called");
      },
    });
    expect(noKey.source).toBe("fallback");
    expect(parseReleaseNotes(noKey.markdown, version).highlights[0]?.area).toBe("Updates");

    const apiError = await generateStructuredReleaseNotes({
      version,
      commits,
      useAi: true,
      apiKey: "test-key",
      log: (msg) => logs.push(msg),
      summarize: async () => {
        throw new Error("Anthropic API returned 503");
      },
    });
    expect(apiError.source).toBe("fallback");
    expect(parseReleaseNotes(apiError.markdown, version).highlights).toHaveLength(1);

    const invalidOutput = await generateStructuredReleaseNotes({
      version,
      commits,
      useAi: true,
      apiKey: "test-key",
      log: (msg) => logs.push(msg),
      summarize: async () => [{ area: "Unknown", title: "Bad", summary: "Bad" }],
    });
    expect(invalidOutput.source).toBe("fallback");
    expect(parseReleaseNotes(invalidOutput.markdown, version).highlights).toHaveLength(1);

    const emptyNightly = await generateStructuredReleaseNotes({
      version,
      commits: [],
      commit: "1234567890abcdef1234567890abcdef12345678",
      useAi: true,
      apiKey: "test-key",
      log: (msg) => logs.push(msg),
      summarize: async () => {
        throw new Error("should not call AI on empty range");
      },
    });
    expect(emptyNightly.source).toBe("fallback-empty");
    const parsedEmpty = parseReleaseNotes(emptyNightly.markdown, version);
    expect(parsedEmpty.date).toBe("2026-12-24");
    expect(parsedEmpty.highlights).toEqual([
      {
        area: "Core",
        title: "Maintenance nightly build",
        summary: "Rebuilt nightly package from commit 1234567 with no new source changes since the previous release.",
      },
    ]);

    await expect(
      generateStructuredReleaseNotes({ version: "0.7.0", commits: [], useAi: false }),
    ).rejects.toThrow(/No commits/);
  });

  it("generates and validates nightly structured notes from --previous-ref including forced 0-commit builds", () => {
    const dir = tempDir("nightly-release-draft");
    try {
      const repo = join(dir, "repo");
      const genScript = join(process.cwd(), "scripts", "generate-release-notes.mjs");
      const valScript = join(process.cwd(), "scripts", "validate-release-notes.mjs");
      const git = (...args: string[]) => {
        const res = spawnSync("git", args, {
          cwd: repo,
          encoding: "utf8",
          env: {
            PATH: process.env.PATH,
            GIT_AUTHOR_NAME: "Example",
            GIT_AUTHOR_EMAIL: "example@example.com",
            GIT_COMMITTER_NAME: "Example",
            GIT_COMMITTER_EMAIL: "example@example.com",
          },
        });
        expect(res.status, res.stderr).toBe(0);
        return res.stdout.trim();
      };
      mkdirSync(repo, { recursive: true });
      git("init");
      git("commit", "--allow-empty", "-m", "chore: initial release");
      git("tag", "v0.6.0");
      git("commit", "--allow-empty", "-m", "feat(cli): older nightly feature");
      const prevNightlySha = git("rev-parse", "HEAD");
      git("commit", "--allow-empty", "-m", "feat(updates): embed nightly highlights");

      const notesPath = join(dir, "nightly.md");
      const nightlyVersion = "0.7.0-nightly.20261224.0";
      const gen = spawnSync(
        process.execPath,
        [
          genScript,
          "--structured",
          "--ai",
          "--version",
          nightlyVersion,
          "--previous-ref",
          prevNightlySha,
          "--output",
          notesPath,
          "--overwrite",
        ],
        { cwd: repo, encoding: "utf8", env: { PATH: process.env.PATH } },
      );
      expect(gen.status, gen.stderr).toBe(0);
      const parsed = parseReleaseNotes(readFileSync(notesPath, "utf8"), nightlyVersion);
      expect(parsed.date).toBe("2026-12-24");
      expect(parsed.highlights).toEqual([
        {
          area: "Updates",
          title: "embed nightly highlights",
          summary: "embed nightly highlights",
        },
      ]);

      const check = spawnSync(process.execPath, [valScript, nightlyVersion, "--file", notesPath], {
        cwd: repo,
        encoding: "utf8",
        env: { PATH: process.env.PATH },
      });
      expect(check.status, check.stderr).toBe(0);

      // Forced rebuild on the exact same commit (0 commits in HEAD..HEAD).
      const forcedVersion = "0.7.0-nightly.20261224.1";
      const forcedGen = spawnSync(
        process.execPath,
        [
          genScript,
          "--structured",
          "--ai",
          "--version",
          forcedVersion,
          "--previous-ref",
          "HEAD",
          "--output",
          notesPath,
          "--overwrite",
        ],
        { cwd: repo, encoding: "utf8", env: { PATH: process.env.PATH } },
      );
      expect(forcedGen.status, forcedGen.stderr).toBe(0);
      const parsedForced = parseReleaseNotes(readFileSync(notesPath, "utf8"), forcedVersion);
      expect(parsedForced.highlights).toHaveLength(1);
      expect(parsedForced.highlights[0]?.title).toBe("Maintenance nightly build");
    } finally {
      removeDir(dir);
    }
  });
});
