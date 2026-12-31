import { StapleError, type PersonDecision } from "./types.js";

export type RevisionRef = number | string;
export type PageState = "active" | "archived" | "retracted";

export interface PageDetails {
  title?: string;
  tags?: string[];
  projectId?: string | null;
}

export interface PageWrite extends PageDetails {
  author?: string | null;
  changeSummary?: string | null;
  baseRevision?: RevisionRef | null;
}

export interface PageDecision {
  person?: PersonDecision | null;
  author?: string | null;
}

export interface PageTakeBack extends PageDecision {
  reason?: string;
  baseRevision: RevisionRef;
}

const reserved = new Set([
  "ls", "list", "search", "show", "get", "put", "new", "edit", "link", "unlink", "promote",
  "history", "revisions", "archive", "unarchive", "revert", "retract", "restore", "rm", "delete", "help",
]);

export function assertPageName(name: string, prefix: string): void {
  if (typeof name !== "string" || !/^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/.test(name)) {
    throw new StapleError("validation", "Use 1–80 lowercase letters or digits, with hyphens only between them.", { name });
  }
  const ref = /^(?:i-)?([a-z]+)-[0-9]+$/.exec(name);
  if (reserved.has(name) || /^(?:i-)?[0-9]+$/.test(name) || ref?.[1]?.toUpperCase() === prefix.toUpperCase()) {
    throw new StapleError("validation", `"${name}" is reserved for a command or workspace reference.`, { name });
  }
}

export function pageTitle(title: string): string {
  if (typeof title !== "string" || !title.trim()) throw new StapleError("validation", "Give the page a title.");
  return title.trim();
}

export function pageTags(tags: string[]): string[] {
  if (!Array.isArray(tags) || tags.some(tag => typeof tag !== "string" || !tag.trim())) {
    throw new StapleError("validation", "Page tags must be an array of non-empty strings.");
  }
  return [...new Set(tags.map(tag => tag.trim()))];
}

export function pageTokens(body: string): number {
  return Math.ceil(body.length / 4);
}

export function requirePerson({ person }: PageDecision = {}): void {
  if (typeof person?.via !== "string" || !person.via.trim()) {
    throw new StapleError("validation", "Only a person can archive, unarchive, revert, retract or restore a page.");
  }
}

export function pageReason(reason?: string): string {
  if (!reason?.trim()) throw new StapleError("validation", "Give a reason to revert or retract a page.");
  return reason.trim();
}

/** Treat user input as words, never as FTS operators, column selectors or prefix expressions. */
export function searchTerms(query: string): string[] {
  return [...new Set(query.toLowerCase().normalize("NFC").match(/[\p{L}\p{N}]+/gu))];
}

/** Match prefixes of two or more characters. Only pass the words from searchTerms. */
export function pageSearchMatch(terms: readonly string[]): string {
  return terms.map(term => `"${term}"${[...term].length >= 2 ? "*" : ""}`).join(" AND ");
}

/** SQLite marks matched text with a per-query delimiter. Surfaces render these spans as text. */
export function pageSnippet(marked: string, delimiter: string) {
  const snippet = marked.split(delimiter).map((text, i) => ({ text, match: i % 2 === 1 })).filter(span => span.text);
  const matchedTerms = [...new Set(snippet.filter(span => span.match).map(span => span.text))];
  return { snippet, matchedTerms };
}
