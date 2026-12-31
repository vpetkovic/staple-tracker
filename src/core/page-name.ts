const reserved = new Set([
  "ls", "list", "search", "show", "get", "put", "new", "edit", "link", "unlink", "promote",
  "history", "revisions", "archive", "unarchive", "revert", "retract", "restore", "rm", "delete", "help",
]);

export function suggestedPageName(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 80).replace(/^-|-$/g, "");
}

export function pageNameError(name: string, prefix: string): string | null {
  if (typeof name !== "string" || !/^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/.test(name)) {
    return "Use 1–80 lowercase letters or digits, with hyphens only between them.";
  }
  const ref = /^(?:i-)?([a-z]+)-[0-9]+$/.exec(name);
  if (reserved.has(name) || /^(?:i-)?[0-9]+$/.test(name) || ref?.[1]?.toUpperCase() === prefix.toUpperCase()) {
    return `"${name}" is reserved for a command or workspace reference.`;
  }
  return null;
}
