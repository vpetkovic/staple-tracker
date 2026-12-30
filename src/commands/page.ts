import { parseArgs } from "node:util";
import { readInputFile } from "../core/input-file.js";
import { pageLinkMetadata } from "../core/page-context.js";
import type { PageStore } from "../core/page-store.js";
import { StapleError } from "../core/types.js";
import { configuredHumanName } from "../mcp-view-actions.js";
import { readStdinToEnd } from "../onboarding/prompts.js";

const text = { type: "string" } as const;
const flag = { type: "boolean" } as const;
const common = { db: text, ws: text, json: flag, "ack-renumber": flag };

const options = {
  ...common, person: flag, name: text, title: text, project: text, tag: { ...text, multiple: true },
  archived: flag, retracted: flag, all: flag, limit: text, "include-ticket-docs": flag,
  revision: text, revisions: flag, put: text, base: text, summary: text, details: flag,
  revert: text, archive: flag, unarchive: flag, retract: flag, restore: flag, reason: text, pin: text,
} as const;
const takesText = new Set(Object.entries(options).filter(([, option]) => option.type === "string").map(([key]) => `--${key}`));

export function parsePageArgs(rest: string[]) {
  const args: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i]!;
    if (word === "--") {
      args.push(...rest.slice(i));
      break;
    }
    const next = rest[i + 1];
    // parseArgs needs the equals form for literal values starting with a dash.
    if (next === "--pin" && takesText.has(word)) {
      args.push(`${word}=--pin`);
      i++;
    } else if (word === "--pin" && !(next && (/^\d+$/.test(next) || uuid.test(next)))) {
      args.push("--pin=head");
    } else {
      args.push(word);
    }
  }
  return parseArgs({ args, allowPositionals: true, options });
}

function invalid(message: string): never {
  throw new StapleError("validation", message);
}

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

function revision(raw: string) {
  if (/^[1-9]\d*$/.test(raw) && Number.isSafeInteger(Number(raw))) return Number(raw);
  if (uuid.test(raw)) return raw.toLowerCase();
  return invalid(`Expected a revision number or UUID, got "${raw}".`);
}

export function runPageCommand(
  pages: PageStore, { values: v, positionals }: ReturnType<typeof parsePageArgs>, agent: string, outJson: (value: unknown) => void,
) {
  const [first, second, third] = positionals;
  if (!first) return invalid("Use staple page <name>, ls, search, link, unlink or promote.");
  const check = (count: number, ...allowed: string[]) => {
    if (positionals.length !== count) invalid(`Check the arguments for staple page ${first}. See staple page --help.`);
    for (const key of Object.keys(v)) {
      if (!Object.hasOwn(common, key) && !allowed.includes(key)) invalid(`--${key} does not apply here. See staple page --help.`);
    }
  };
  const print = (result: unknown, line: string) => v.json ? outJson(result) : console.log(line);
  const filters = { project: v.project, tag: v.tag?.[0] };
  if ((first === "ls" || first === "search") && (v.tag?.length ?? 0) > 1) invalid("Filter by one --tag at a time.");
  if (first === "ls") {
    check(1, "project", "tag", "archived", "retracted", "all");
    if ([v.archived, v.retracted, v.all].filter(Boolean).length > 1) invalid("Choose one of --archived, --retracted or --all.");
    const result = pages.listPages({ ...filters, state: v.all ? "all" : v.archived ? "archived" : v.retracted ? "retracted" : "active" });
    if (v.json) return outJson(result);
    const width = result.pages.reduce((max, p) => Math.max(max, p.name.length), "Name".length);
    console.log(`${"Name".padEnd(width)}  Rev   State      Title`);
    for (const p of result.pages) {
      const tags = p.tags.length ? `  [${p.tags.join(", ")}]` : "";
      console.log(`${p.name.padEnd(width)}  ${("r" + p.currentRevision).padEnd(4)}  ${p.state.padEnd(9)}  ${p.title}${tags}`);
    }
    return console.log(`${result.activeCount} active, ${result.archivedCount} archived, ${result.retractedCount} retracted`);
  }
  if (first === "search") {
    check(2, "project", "tag", "limit", "include-ticket-docs");
    if (!second?.trim()) return invalid("Supply a query to staple page search.");
    if (v.limit !== undefined && !/^\d+$/.test(v.limit)) invalid("--limit needs a non-negative integer.");
    const result = pages.searchPages(second, { ...filters, limit: v.limit === undefined ? undefined : Number(v.limit), includeTicketDocs: v["include-ticket-docs"] });
    if (v.json) return outJson(result);
    for (const p of result.pages) {
      const snippet = p.snippet.map(span => span.match ? `**${span.text}**` : span.text).join("");
      console.log(`${p.name}  ${p.title}\n  ${snippet}`);
    }
    if (!result.pages.length) console.log("No matching pages.");
    if (result.ticketDocuments.length) console.log(`Ticket documents: ${result.ticketDocuments.map(d => `${d.identifier}/${d.key}`).join(", ")}`);
    return;
  }

  const writeAuthor = () => {
    if (!v.person) return agent;
    return configuredHumanName() ?? invalid('--person needs your name. Run `staple config set humanName "Your Name"` first.');
  };
  if (first === "unlink") {
    check(3);
    const unlinked = pages.unlinkPage(second!, third!);
    return print({ unlinked }, `${second} ${unlinked ? "unlinked from" : "already unlinked from"} ${third}`);
  }
  if (first === "link") {
    check(3, "person", "pin");
    const link = pages.linkPage(second!, third!, {
      author: writeAuthor(), mode: v.pin === undefined ? undefined : "pinned",
      revision: v.pin === undefined || v.pin === "head" ? undefined : revision(v.pin),
    });
    return print(pageLinkMetadata(link), `${link.name} → ${link.identifier}  ${link.mode} r${link.revision}`);
  }

  const details = { title: v.title, tags: v.tag, projectId: v.project };
  const detailFlags = ["title", "project", "tag"];
  const saved = (p: ReturnType<PageStore["getPage"]>) => print(p, `${p.name} @ revision ${p.revision} (${p.state})`);
  if (first === "promote") {
    check(3, "name", "person", ...detailFlags);
    if (!v.name) return invalid("Supply --name <name> for the new page.");
    return saved(pages.promoteDocumentToPage(second!, third!, { ...details, name: v.name, author: writeAuthor() }));
  }
  if (v.put !== undefined) {
    check(1, "put", "base", "summary", "person", ...detailFlags);
    const author = writeAuthor();
    const body = v.put === "-" ? readStdinToEnd() : readInputFile(v.put, "--put", "utf8");
    return saved(pages.putPage(first, body, {
      ...details, author, changeSummary: v.summary, baseRevision: v.base === undefined ? 0 : revision(v.base),
    }));
  }
  if (v.details) {
    check(1, "details", ...detailFlags);
    if (v.title === undefined && !v.tag && v.project === undefined) invalid("Supply --title, --project or --tag with --details.");
    return saved(pages.updateDetails(first, { ...details, projectId: v.project === "none" ? null : v.project }));
  }
  const decision = (["archive", "unarchive", "revert", "retract", "restore"] as const).find(key => v[key] !== undefined);
  if (decision) {
    if (!v.person) return invalid(`Only a person can do this. Pass --${decision} with --person.`);
    const archive = decision === "archive" || decision === "unarchive";
    check(1, decision, "person", ...(archive ? [] : ["base", "reason"]));
    const author = writeAuthor();
    const person = { via: "cli" };
    if (archive) {
      return saved(decision === "archive" ? pages.archivePage(first, { author, person }) : pages.unarchivePage(first, { author, person }));
    }
    const baseRevision = v.base === undefined ? pages.getPage(first).headRevisionId : revision(v.base);
    const options = { person, author, baseRevision, reason: v.reason };
    if (decision === "revert") return saved(pages.revertPage(first, revision(v.revert!), options));
    return saved(decision === "retract" ? pages.retractPage(first, options) : pages.restorePage(first, options));
  }
  if (v.revisions) {
    check(1, "revisions");
    const history = pages.listRevisions(first);
    if (v.json) return outJson(history);
    for (const r of history) {
      const pins = r.pinnedBy.map(issue => issue.identifier).join(", ");
      console.log(`r${r.revision}  ${r.revisionAt.slice(0, 16)}  ${r.author ?? "?"}  ${r.retracted ? "[retracted] " : ""}${r.changeSummary ?? ""}${pins ? "  pinned by " + pins : ""}`);
    }
    return;
  }
  check(1, "revision");
  const page = pages.getPage(first, v.revision === undefined ? undefined : revision(v.revision));
  const body = page.retracted ? page.changeSummary : page.body;
  return print(page, `# ${page.title} @ r${page.revision} (${page.state})\n\n${body ?? ""}`);
}
