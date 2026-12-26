/**
 * JSON that can carry a piece of its source text unchanged.
 *
 * `JSON.parse` loses what it does not model: key order, number spelling, escapes. A flow holds
 * blocks a newer Staple wrote, and those must come back out byte for byte, so the stored form is
 * read one level at a time as source slices and written back with `RawJson` in place.
 */

/** Source text to write out exactly as it is. No field may be called `$raw` (`registerFlowBlock`). */
export interface RawJson {
  readonly $raw: string;
}

export type JsonOut = string | number | boolean | null | RawJson | readonly JsonOut[] | { readonly [key: string]: JsonOut };

export function isRawJson(value: unknown): value is RawJson {
  return typeof value === "object" && value !== null && typeof (value as RawJson).$raw === "string" && Object.keys(value).length === 1;
}

/** Keys in code-unit order, no insignificant whitespace, `RawJson` verbatim. */
export function canonicalJson(value: JsonOut): string {
  if (typeof value === "number" && !Number.isFinite(value)) throw new RangeError(`${value} has no JSON form`);
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  if (isRawJson(value)) return value.$raw;
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const members = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${members.map(([key, member]) => `${JSON.stringify(key)}:${canonicalJson(member)}`).join(",")}}`;
}

// The readers below take JSON that already parsed, so they look only for where a value ends.

/** The source of each member of an object, or null when `source` is not an object. */
export function membersOf(source: string): ReadonlyMap<string, string> | null {
  if (!source.startsWith("{")) return null;
  return new Map(segments(source).map((member) => {
    const keyEnd = stringEnd(member, 0) + 1;
    return [JSON.parse(member.slice(0, keyEnd)) as string, member.slice(member.indexOf(":", keyEnd) + 1).trim()];
  }));
}

/** The source of each item of an array, or null when `source` is not an array. */
export function itemsOf(source: string): string[] | null {
  return source.startsWith("[") ? segments(source) : null;
}

/** A string, number, boolean or null; undefined for an object or an array. */
export function scalarOf(source: string): string | number | boolean | null | undefined {
  return source.startsWith("{") || source.startsWith("[") ? undefined : JSON.parse(source);
}

/** The same JSON on indented lines, every scalar spelled as it was. To read and to compare, never to store. */
export function indentedJson(source: string, indent = ""): string {
  const deeper = `${indent}  `;
  const members = membersOf(source);
  const lines = members ? [...members].map(([key, value]) => `${JSON.stringify(key)}: ${indentedJson(value, deeper)}`)
    : itemsOf(source)?.map((item) => indentedJson(item, deeper));
  if (!lines) return source;
  const [open, close] = members ? "{}" : "[]";
  return lines.length ? `${open}\n${lines.map((line) => deeper + line).join(",\n")}\n${indent}${close}` : `${open}${close}`;
}

/** The comma-separated parts directly inside an object or array. */
function segments(source: string): string[] {
  const inner = source.slice(1, -1);
  if (inner.trim() === "") return [];
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const char = inner[i];
    if (char === '"') i = stringEnd(inner, i);
    else if (char === "{" || char === "[") depth++;
    else if (char === "}" || char === "]") depth--;
    else if (char === "," && depth === 0) {
      parts.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(inner.slice(start).trim());
  return parts;
}

/** The index of the quote closing the string that opens at `start`. */
function stringEnd(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
  return i;
}
