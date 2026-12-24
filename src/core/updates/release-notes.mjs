// Shared by the dependency-free release plan, drafting CLI and package builder.
// The frontmatter is deliberately limited to two literal scalars. Each Markdown
// heading owns one line of prose and at most one optional field.
export const AREAS = [
  "CLI", "MCP", "Web UI", "Plan", "Queue", "Autopilot", "Sync", "Updates", "Integrations", "Analytics", "Core",
];

/** Where `docsPath` leads. The page reads it from the server and holds no origin of its own. */
export const DOCS_ORIGIN = "https://vpetkovic.github.io/staple-tracker";

export function plain(value, field, limit) {
  if (typeof value !== "string" || !value || [...value].length > limit || /[<>\p{Cc}`]|\[.*\]\s*[(\[]|\*\*|__|~~/u.test(value)) {
    throw new Error(`Expected plain text for ${field} (1–${limit} characters)`);
  }
  return value;
}

export function validateDocsPath(path) {
  if (typeof path !== "string" || path.length > 2048 || !/^\/(?!\/)[\w./#?=&~-]*$/.test(path) || path.includes("..")) {
    throw new Error("Invalid site-relative docsPath");
  }
  return path;
}

export function parseReleaseNotes(source, expectedVersion) {
  source = source.replaceAll("\r\n", "\n");
  const header = /^---\nversion: ((?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}(?:-nightly\.\d{8}\.(?:0|[1-9]\d*))?)\ndate: (\d{4}-\d{2}-\d{2})\n---\n/.exec(source);
  if (!header) throw new Error("Expected release frontmatter with version: X.Y.Z and date: YYYY-MM-DD");
  const [, version, date] = header;
  if (expectedVersion !== undefined && version !== expectedVersion) {
    throw new Error(`Expected version ${expectedVersion}, got ${version}`);
  }
  const day = new Date(date);
  if (isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== date) throw new Error("Invalid release date");

  const highlights = [];
  const manualActions = [];
  const lines = source.slice(header[0].length).split("\n").map((line) => line.trim()).filter(Boolean);
  let i = 0;
  function prose(field, limit) {
    const line = lines[i++];
    if (/^(?:#|Docs:|Command:)/.test(line)) throw new Error(`Missing ${field}`);
    return plain(line, field, limit);
  }

  while (i < lines.length && lines[i] !== "## Manual actions") {
    const match = /^## (.+?) \| (.+)$/.exec(lines[i++]);
    if (!match || !AREAS.includes(match[1])) throw new Error(`Expected ## <area> | <title> with area in ${AREAS.join(", ")}`);
    const title = plain(match[2].trim(), "title", 60);
    if (title.endsWith(".")) throw new Error("Highlight title must not end with a period");
    const highlight = { area: match[1], title, summary: prose("summary", 160) };
    if (lines[i]?.startsWith("Docs: ")) {
      const path = lines[i++].slice(6);
      validateDocsPath(path);
      highlight.docsPath = path;
    }
    highlights.push(highlight);
  }
  if (highlights.length < 1 || highlights.length > 5) throw new Error("Expected 1–5 highlights");

  if (i < lines.length) {
    i++;
    if (!lines[i]) throw new Error("Expected a manual action");
    while (i < lines.length) {
      const title = /^### (.+)$/.exec(lines[i++])?.[1];
      const action = { title: plain(title, "action title", 160), detail: prose("action detail", 1000) };
      if (lines[i]?.startsWith("Command: ")) {
        action.command = plain(lines[i++].slice(9).trim(), "command", 1000);
      }
      manualActions.push(action);
    }
  }
  return { version, date, highlights, manualActions };
}

function escapeMarkdown(text) {
  return text.replace(/[\\*_~[\]]/g, "\\$&");
}

export function renderReleaseNotes({ version, date, highlights, manualActions }) {
  const lines = ["<!-- manual-release-notes -->", "", `**v${version}** · ${date}`, ""];
  for (const { area, title, summary, docsPath } of highlights) {
    const docs = docsPath ? ` [Docs](${DOCS_ORIGIN}${docsPath})` : "";
    lines.push(`- **${area} · ${escapeMarkdown(title)}** — ${escapeMarkdown(summary)}${docs}`);
  }
  if (manualActions.length) {
    lines.push("", "### Manual actions", "");
    for (const { title, detail, command } of manualActions) {
      lines.push(`- **${escapeMarkdown(title)}** — ${escapeMarkdown(detail)}` + (command ? ` \`${command}\`` : ""));
    }
  }
  return lines.join("\n") + "\n";
}
