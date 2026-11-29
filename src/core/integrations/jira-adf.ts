/**
 * Jira Cloud descriptions are Atlassian Document Format (ADF), a JSON tree. The saved copy holds
 * markdown, so the common nodes are rendered and any other node keeps its text. Input is the
 * provider's, so nothing here trusts its shape, depth or size.
 */
const MAX_DEPTH = 40;

interface Node { type?: unknown; text?: unknown; attrs?: Record<string, unknown>; marks?: unknown; content?: unknown }

const asNode = (value: unknown): Node | null => (value && typeof value === "object" && !Array.isArray(value) ? value as Node : null);
const children = (node: Node): Node[] => (Array.isArray(node.content) ? node.content.map(asNode).filter((n): n is Node => n !== null) : []);
const attr = (node: Node, key: string): string | null => (typeof node.attrs?.[key] === "string" ? node.attrs[key] as string : null);
const safeHref = (href: string | null) => (href && /^https?:\/\//i.test(href) && !/[\s()]/.test(href) ? href : null);

/** A description as markdown, bounded to `maxBytes`. A plain string (an older field) is returned as is. */
export function adfToMarkdown(value: unknown, maxBytes = 200_000): string {
  const out = typeof value === "string" ? value : asNode(value) ? blocks(children(asNode(value)!), 0) : "";
  const text = out.trim();
  if (Buffer.byteLength(text) <= maxBytes) return text;
  return `${Buffer.from(text).subarray(0, maxBytes).toString("utf8").replace(/�+$/, "")}\n\n…`;
}

function blocks(nodes: Node[], depth: number): string {
  return nodes.map(n => block(n, depth)).filter(b => b.trim() !== "").join("\n\n");
}

function block(node: Node, depth: number): string {
  if (depth > MAX_DEPTH) return "";
  const inner = children(node);
  switch (node.type) {
    case "paragraph": return inline(inner, depth);
    case "heading": {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 1));
      return `${"#".repeat(level)} ${inline(inner, depth)}`;
    }
    case "bulletList": return list(inner, depth, () => "- ");
    case "orderedList": {
      const start = Math.max(1, Number(node.attrs?.order) || 1);
      return list(inner, depth, i => `${start + i}. `);
    }
    case "codeBlock": {
      const language = (attr(node, "language") ?? "").replace(/[^A-Za-z0-9_+#.-]/g, "");
      const code = inner.map(n => (typeof n.text === "string" ? n.text : "")).join("");
      const fence = code.includes("```") ? "~~~" : "```";
      return `${fence}${language}\n${code}\n${fence}`;
    }
    case "blockquote": return blocks(inner, depth + 1).split("\n").map(l => (l ? `> ${l}` : ">")).join("\n");
    case "rule": return "---";
    case "mediaSingle": case "mediaGroup": case "media": return "";
    case "text": case "hardBreak": case "mention": case "emoji": case "inlineCard": case "date": case "status": return inline([node], depth);
    // Panels, expands, tables, layouts and anything newer: their text, in order.
    default: return inner.length ? blocks(inner, depth + 1) : inline([node], depth);
  }
}

function list(items: Node[], depth: number, marker: (i: number) => string): string {
  return items.map((item, i) => {
    const prefix = marker(i);
    const pad = " ".repeat(prefix.length);
    const body = item.type === "listItem" ? children(item).map(n => block(n, depth + 1)).filter(Boolean).join("\n") : block(item, depth + 1);
    return body.split("\n").map((line, j) => (j === 0 ? prefix + line : line ? pad + line : line)).join("\n");
  }).join("\n");
}

function inline(nodes: Node[], depth: number): string {
  return nodes.map(n => {
    switch (n.type) {
      case "text": return marked(typeof n.text === "string" ? n.text : "", n.marks);
      case "hardBreak": return "  \n";
      case "mention": return attr(n, "text") ?? "@someone";
      case "emoji": return attr(n, "text") ?? attr(n, "shortName") ?? "";
      case "inlineCard": case "blockCard": return safeHref(attr(n, "url")) ?? "";
      case "date": {
        const at = Number(attr(n, "timestamp"));
        return Number.isFinite(at) && at > 0 ? new Date(at).toISOString().slice(0, 10) : "";
      }
      case "status": return attr(n, "text") ?? "";
      default: return depth > MAX_DEPTH ? "" : inline(children(n), depth + 1);
    }
  }).join("");
}

function marked(text: string, marks: unknown): string {
  if (!text || !Array.isArray(marks)) return text;
  let out = text;
  let href: string | null = null;
  for (const mark of marks.map(asNode)) {
    switch (mark?.type) {
      case "strong": out = `**${out}**`; break;
      case "em": out = `*${out}*`; break;
      case "strike": out = `~~${out}~~`; break;
      case "code": out = `\`${out.replace(/`/g, "'")}\``; break;
      case "link": href = safeHref(attr(mark, "href")); break;
    }
  }
  return href ? `[${out}](${href})` : out;
}
