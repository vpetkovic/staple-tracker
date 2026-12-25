/** `plan` -> `Plan`, `design-notes` -> `Design notes`: a key as a name. */
export const documentName = (key: string, title?: string | null): string =>
  title?.trim() || (key.charAt(0).toUpperCase() + key.slice(1)).replace(/[-_]+/g, " ");

/** Whether a revision's author reads as an agent or a person: an agent's name is hyphenated. */
export const personKind = (name: string): "agent" | "human" => (/[-_]/.test(name) ? "agent" : "human");
