#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compareSemver, parseStableTag } from "./plan-nightly.mjs";
import { AREAS, parseReleaseNotes } from "../src/core/updates/release-notes.mjs";

const SQUASH_PR_RE = /\(#(\d+)\)\s*$/;
const MERGE_PR_RE = /^Merge pull request #(\d+)\b/i;
const PULL_REQUEST_BODY_LIMIT = 300;
const MAX_HIGHLIGHTS = 7;
export const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-5-5";
export const DEFAULT_ANTHROPIC_EFFORT = "medium";
const VALID_EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);
const ANTHROPIC_API_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";
const TOOL_NAME = "publish_release_highlights";

export const SUMMARY_INSTRUCTIONS = `Write up to 7 bullet points summarizing user-facing changes for a Staple (staple-cli) release. Staple includes the CLI, MCP server, local web UI, hub/cloud sync, and bundled agent skills.

Give a feature a bullet only when it lets users do something they could not do before, removes a real limitation they hit in normal use, or cuts meaningful steps or wait time from a common task. Judge the outcome, regardless of the commit prefix. A new setting, a large diff, or support for one more edge case is not enough.

Lead with new capabilities. Give a bug fix its own bullet only when the source shows lost work or a core workflow that users could not complete in normal use. Leave isolated failures, cosmetic polish, and routine fixes in the count. Skip internal refactors, docs-only edits, tests, CI changes, and dependency bumps. Group commits only when they deliver the same user outcome. Seven is a ceiling. Stop when the qualifying changes run out, even if that leaves zero bullets.

Each bullet has a short feature name ("label", plain text, no final period) and one sentence ("detail") of at most 20 words. Say what the user can do or what now works. Use product names people see in Staple (CLI, MCP, Tasks, Features, Milestones, Plan, Inbox, Queue, Analytics, Hub, Sync) and leave out implementation details. Describe the shipped behavior at the end of the range. No title, headings, introduction, example prompts, hype, PR numbers, or em dashes.

Call the ${TOOL_NAME} tool with the highlights array. For each highlight, include "commits" with the bracketed input numbers of all commits it covers. The release script adds the formatting, count of remaining fixes and performance improvements, and contributor credit.`;

export function extractPullRequestNumber(subject) {
  const mergeMatch = MERGE_PR_RE.exec(subject);
  if (mergeMatch) return Number(mergeMatch[1]);
  const squashMatch = SQUASH_PR_RE.exec(subject);
  if (squashMatch) return Number(squashMatch[1]);
  return undefined;
}

export function isMergePullRequestSubject(subject) {
  return MERGE_PR_RE.test(subject);
}

export function effectiveCommitTitle(commit, pullRequests) {
  const number = extractPullRequestNumber(commit.subject);
  const pr = number === undefined ? undefined : pullRequests.get(number);
  if (pr?.title && isMergePullRequestSubject(commit.subject)) {
    return pr.title.trim();
  }
  return commit.subject.trim();
}

export function findPreviousStableTag(tags, currentTag) {
  const current = parseStableTag(currentTag);
  if (!current) return null;
  let best = null;
  let bestTuple = null;
  for (const tag of tags) {
    const tuple = parseStableTag(tag);
    if (!tuple) continue;
    if (compareSemver(tuple, current) >= 0) continue;
    if (bestTuple === null || compareSemver(tuple, bestTuple) > 0) {
      best = tag;
      bestTuple = tuple;
    }
  }
  return best;
}

/** Keeps the prose of a PR body: no images, tables, headings, HTML, or verification sections. */
export function trimPullRequestBody(body, limit = PULL_REQUEST_BODY_LIMIT) {
  if (typeof body !== "string" || body.trim() === "") return "";
  const [prose = ""] = body.split(
    /\r?\n#+\s*(?:Verification|Test(?:ing|\s+plan)?|Screenshots|Checklist)\b/i,
  );
  const text = prose
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "" && !/^\s*[!|#<]/.test(line))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= limit) return text;
  // Avoid splitting a UTF-16 surrogate pair (e.g. half an emoji).
  return `${text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "")}...`;
}

export function buildSummaryInput(commits, pullRequests) {
  return commits
    .flatMap((commit, index) => {
      const title = effectiveCommitTitle(commit, pullRequests);
      const source = `[${index + 1}] ${title}`;
      const number = extractPullRequestNumber(commit.subject);
      const pr = number === undefined ? undefined : pullRequests.get(number);
      if (!pr) return [source];
      const line = `${source} [+${pr.additions} -${pr.deletions}, ${pr.changedFiles} files]`;
      const body = trimPullRequestBody(pr.body);
      return body ? [line, `  > ${body}`] : [line];
    })
    .join("\n");
}

/** PR authors without bots, plus authors of direct pushes who have no PR in the range. */
export function countContributors(commits, pullRequests) {
  const people = new Set();
  const prAuthorNames = new Set();
  const directAuthors = [];

  for (const commit of commits) {
    const number = extractPullRequestNumber(commit.subject);
    const author = number === undefined ? undefined : pullRequests.get(number)?.author;
    if (!author) {
      if (commit.authorName) directAuthors.push(commit.authorName);
      continue;
    }
    if (author.__typename === "Bot" || author.login.endsWith("[bot]")) continue;
    people.add(author.login);
    if (commit.authorName) prAuthorNames.add(commit.authorName);
    if (author.name) prAuthorNames.add(author.name);
  }

  for (const name of directAuthors) {
    if (!name.endsWith("[bot]") && !prAuthorNames.has(name)) {
      people.add(name);
    }
  }
  return people.size;
}

export function buildReleaseHeader(version, changes, contributors) {
  const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
  const cleanVersion = version.replace(/^v/, "");
  if (contributors > 0) {
    return `**v${cleanVersion}** · ${plural(changes, "change")} from ${plural(contributors, "contributor")}`;
  }
  return `**v${cleanVersion}** · ${plural(changes, "change")}`;
}

export function formatReleaseSummary(commits, selected, pullRequests = new Map()) {
  if (!Array.isArray(selected)) return null;
  const highlights = selected.slice(0, MAX_HIGHLIGHTS);
  const covered = new Set();

  for (const highlight of highlights) {
    if (
      !highlight ||
      typeof highlight.label !== "string" ||
      highlight.label.trim() === "" ||
      typeof highlight.detail !== "string" ||
      highlight.detail.trim() === "" ||
      !Array.isArray(highlight.commits) ||
      highlight.commits.length === 0
    ) {
      return null;
    }
    for (const id of highlight.commits) {
      if (!Number.isInteger(id) || id < 1 || id > commits.length) {
        return null;
      }
      covered.add(id);
    }
  }

  const bullets = highlights.map(
    ({ label, detail }) => `- **${label.trim().replace(/\.$/, "")}.** ${detail.trim()}`,
  );

  const remaining = commits.flatMap((commit, index) => {
    if (covered.has(index + 1)) return [];
    const title = effectiveCommitTitle(commit, pullRequests);
    const match = /^(fix|perf)(?:\([^)]*\))?!?:/i.exec(title);
    return match ? [match[1].toLowerCase()] : [];
  });

  if (remaining.length === 0) return bullets.join("\n");

  const count = remaining.length;
  let kind = "bug fixes and performance improvements";
  if (!remaining.includes("perf")) kind = count === 1 ? "bug fix" : "bug fixes";
  if (!remaining.includes("fix")) {
    kind = count === 1 ? "performance improvement" : "performance improvements";
  }

  return bullets.length
    ? `${bullets.join("\n")}\n\n### Plus ${count} more ${kind}.`
    : `**${count} ${kind}.**`;
}

export function assembleReleaseNotes(header, summary, fullChangelog) {
  const trimmedChangelog = typeof fullChangelog === "string" ? fullChangelog.trim() : "";
  const folded = trimmedChangelog
    ? `<details>\n<summary>Full changelog</summary>\n\n${trimmedChangelog}\n\n</details>\n`
    : "";
  return [header, summary, folded].filter(Boolean).join("\n\n");
}

export function parseAnthropicHighlights(response) {
  if (!response || typeof response !== "object") return null;
  if (response.stop_reason && response.stop_reason !== "tool_use" && response.stop_reason !== "end_turn") {
    return null;
  }
  const content = Array.isArray(response.content) ? response.content : [];
  const toolBlock = content.find(
    (block) => block && block.type === "tool_use" && block.name === TOOL_NAME,
  );
  if (!toolBlock || !toolBlock.input || !Array.isArray(toolBlock.input.highlights)) {
    return null;
  }
  return toolBlock.input.highlights;
}

function runCommand(command, args) {
  return execFileSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function readCommits(previousTag, ref) {
  const log = runCommand("git", [
    "log",
    "--first-parent",
    "--reverse",
    "--format=%s%x1f%an",
    `${previousTag}..${ref}`,
  ]);
  return log
    .split(/\r?\n/)
    .filter((line) => line !== "")
    .map((line) => {
      const [subject = "", authorName = ""] = line.split("\x1f");
      return { subject, authorName };
    });
}

function readPullRequests(repository, numbers) {
  const pullRequests = new Map();
  if (numbers.length === 0) return pullRequests;
  const [owner, name] = repository.split("/");
  if (!owner || !name) return pullRequests;

  for (let start = 0; start < numbers.length; start += 100) {
    const fields = numbers
      .slice(start, start + 100)
      .map(
        (number) =>
          `pr${number}: pullRequest(number: ${number}) { title body additions deletions changedFiles author { __typename login ... on User { name } } }`,
      )
      .join("\n");
    const query = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields} } }`;
    const raw = runCommand("gh", [
      "api",
      "graphql",
      "-f",
      `query=${query}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
    ]);
    const parsed = JSON.parse(raw);
    const repoData = parsed?.data?.repository ?? {};
    for (const [alias, pr] of Object.entries(repoData)) {
      if (pr) pullRequests.set(Number(alias.slice(2)), pr);
    }
  }
  return pullRequests;
}

function readFullChangelog({ repository, tag, ref, previousTag }) {
  const raw = runCommand("gh", [
    "api",
    `repos/${repository}/releases/generate-notes`,
    "-f",
    `tag_name=${tag}`,
    "-f",
    `target_commitish=${ref}`,
    "-f",
    `previous_tag_name=${previousTag}`,
  ]);
  const parsed = JSON.parse(raw);
  return typeof parsed?.body === "string" ? parsed.body : "";
}

async function summarizeWithAnthropic(input, { apiKey, model, effort }) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 180_000);
  try {
    const body = {
      model,
      max_tokens: 1536,
      system: SUMMARY_INSTRUCTIONS,
      tools: [
        {
          name: TOOL_NAME,
          description: "Publish structured user-facing release highlights.",
          input_schema: {
            type: "object",
            properties: {
              highlights: {
                type: "array",
                maxItems: MAX_HIGHLIGHTS,
                items: {
                  type: "object",
                  properties: {
                    label: {
                      type: "string",
                      description: "Short feature name in plain text, no trailing period.",
                    },
                    detail: {
                      type: "string",
                      description: "One user-facing sentence of at most 20 words.",
                    },
                    commits: {
                      type: "array",
                      minItems: 1,
                      items: { type: "integer", minimum: 1 },
                      description: "1-based bracketed commit numbers covered by this highlight.",
                    },
                  },
                  required: ["label", "detail", "commits"],
                },
              },
            },
            required: ["highlights"],
          },
        },
      ],
      tool_choice: { type: "tool", name: TOOL_NAME },
      messages: [
        {
          role: "user",
          content: `Choose highlights from these commits:\n${input}`,
        },
      ],
    };
    if (effort) {
      body.output_config = { effort };
    }

    const response = await fetch(ANTHROPIC_API_URL, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": ANTHROPIC_VERSION,
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(`Anthropic API returned ${response.status}: ${errorText.slice(0, 400)}`);
    }

    const payload = await response.json();
    if (payload?.usage) {
      console.error(
        `[release-notes] model=${model} effort=${effort || "default"} input_tokens=${payload.usage.input_tokens ?? "?"} output_tokens=${payload.usage.output_tokens ?? "?"}`,
      );
    }
    return parseAnthropicHighlights(payload);
  } finally {
    clearTimeout(timeout);
  }
}

function draftText(text, limit) {
  const plain = text.replace(SQUASH_PR_RE, "")
    .replace(/<[^>]*>|\]\([^)]*\)|\b(?:I-)?[A-Z]+-\d+\b/g, "")
    .replace(/[<>\[\]*_`~#|\p{Cc}]/gu, " ").replace(/\s+/g, " ").trim()
    .replace(/^(Docs|Command):/i, "$1");
  const characters = [...plain];
  if (characters.length <= limit) return plain;
  const prefix = characters.slice(0, limit - 1).join("");
  return (prefix.replace(/\s+\S*$/, "") || prefix) + "…";
}

export function draftReleaseNotes(version, commits, pullRequests = new Map()) {
  const lines = ["---", `version: ${version}`, `date: ${new Date().toISOString().slice(0, 10)}`, "---"];
  const aliases = { ui: "Web UI", cloud: "Sync", pickup: "Queue", views: "MCP", telemetry: "Analytics" };
  const titles = commits.map(commit => ({
    subject: effectiveCommitTitle(commit, pullRequests),
    body: pullRequests.get(extractPullRequestNumber(commit.subject))?.body ?? commit.body,
  }));
  const changes = titles.filter(({ subject }) => /^(feat|fix|perf)\b/i.test(subject));
  for (const { subject, body } of (changes.length ? changes : titles).slice(0, 5)) {
    const [, scope = "", description = subject] = /^\w+(?:\(([^)]*)\))?!?:\s*(.+)$/.exec(subject) ?? [];
    const key = scope.toLowerCase();
    const area = AREAS.find(a => a.toLowerCase() === key) ?? (Object.hasOwn(aliases, key) ? aliases[key] : "Core");
    const title = draftText(description, 60).replace(/[.\s]+$/, "") || "Release update";
    const summary = draftText(trimPullRequestBody(body), 160) || draftText(description, 160) || title;
    lines.push("", `## ${area} | ${title}`, "", summary);
  }
  const markdown = lines.join("\n") + "\n";
  parseReleaseNotes(markdown, version);
  return markdown;
}

function writeDraft(args, version) {
  const tag = `v${version}`;
  if (!parseStableTag(tag)) throw new Error("Expected --version X.Y.Z");
  const ref = args.ref || "HEAD";
  const tags = runCommand("git", ["tag", "--merged", ref, "--list", "v*.*.*"]).split(/\r?\n/);
  const previous = args["previous-tag"] || findPreviousStableTag(tags, tag);
  // GitHub merge commits carry the PR title in the first line of the body.
  const history = runCommand("git", ["log", "--first-parent", "--format=%s%x1f%b%x00", "--end-of-options",
    previous ? `${previous}..${ref}` : ref, "--"]);
  const commits = history.split("\0").map(row => row.trim()).filter(Boolean).map(row => {
    const [subject, body = ""] = row.split("\x1f");
    if (!isMergePullRequestSubject(subject) || !body) return { subject, body };
    const [title, ...detail] = body.split("\n");
    return { subject: title, body: detail.join("\n") };
  });
  if (!commits.length) throw new Error("No commits to draft from");
  const markdown = draftReleaseNotes(version, commits);
  if (args.dryRun) return process.stdout.write(markdown);
  const output = args.output || `release-notes/${version}.md`;
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, markdown, { flag: "wx" });
  console.error(`Review and edit ${output} before tagging.`);
}

function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--structured") {
      args.structured = true;
      continue;
    }
    if (arg === "--dry-run") {
      args.dryRun = true;
      continue;
    }
    if (!arg.startsWith("--")) {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
    const key = arg.slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`Missing value for --${key}`);
    }
    args[key] = value;
    i += 1;
  }
  return args;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const repository = args.repository || process.env.GITHUB_REPOSITORY;
  const tag = args.tag;
  const ref = args.ref || tag;
  const version = args.version || (tag ? tag.replace(/^v/, "") : "");
  if (args.structured) return writeDraft(args, version);
  const output = args.output;
  const model = args.model || process.env.ANTHROPIC_MODEL || DEFAULT_ANTHROPIC_MODEL;
  const effort = args.effort || process.env.ANTHROPIC_EFFORT || DEFAULT_ANTHROPIC_EFFORT;
  if (effort && !VALID_EFFORTS.has(effort)) {
    throw new Error(`Invalid effort '${effort}'. Expected one of: ${[...VALID_EFFORTS].join(", ")}`);
  }
  const apiKey = process.env.ANTHROPIC_API_KEY;

  if (!repository) throw new Error("Missing --repository (or GITHUB_REPOSITORY)");
  if (!tag) throw new Error("Missing --tag");
  if (!apiKey) {
    console.error("[release-notes] ANTHROPIC_API_KEY is not set; skipping summary generation.");
    return;
  }

  let previousTag = args["previous-tag"];
  if (!previousTag) {
    const allTags = runCommand("git", ["tag", "--list", "v*.*.*"])
      .split(/\r?\n/)
      .filter(Boolean);
    previousTag = findPreviousStableTag(allTags, tag);
  }
  if (!previousTag) {
    console.error(`[release-notes] No previous stable tag found before ${tag}; skipping.`);
    return;
  }

  const commits = readCommits(previousTag, ref);
  if (commits.length === 0) {
    throw new Error(`Empty commit range: ${previousTag}..${ref}`);
  }

  const prNumbers = [
    ...new Set(
      commits
        .map(({ subject }) => extractPullRequestNumber(subject))
        .filter((n) => n !== undefined),
    ),
  ];

  const pullRequests = readPullRequests(repository, prNumbers);
  const fullChangelog = readFullChangelog({ repository, tag, ref, previousTag });
  const header = buildReleaseHeader(version, commits.length, countContributors(commits, pullRequests));
  const summaryInput = buildSummaryInput(commits, pullRequests);

  const selected =
    summaryInput === ""
      ? []
      : await summarizeWithAnthropic(summaryInput, { apiKey, model, effort });

  const summary = formatReleaseSummary(commits, selected, pullRequests);
  if (summary === null) {
    console.error("[release-notes] Model returned invalid highlights; leaving existing release notes.");
    return;
  }

  const markdown = assembleReleaseNotes(header, summary, fullChangelog);

  if (args.dryRun || !output) {
    process.stdout.write(markdown);
    return;
  }

  // Atomic write so downstream CI only publishes the file when complete.
  const tmpPath = `${output}.tmp`;
  writeFileSync(tmpPath, markdown, "utf8");
  renameSync(tmpPath, output);
  console.error(`[release-notes] Wrote ${output} (${commits.length} changes since ${previousTag}).`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`[release-notes] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
