/** Ticket and plan editors accept one path per line or a comma-separated list. */
export function parsePaths(text: string): string[] {
  return [...new Set(text.split(/[,\n]/).map((path) => path.trim()).filter(Boolean))];
}
