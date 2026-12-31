import { expect, it } from "vitest";
import { combineLines } from "./merge";

it.each([
  ["a\nb\nc", "A\nb\nc", "a\nB\nc", "A\nB\nc"],
  ["a\nb\nc\nd\n", "new\na\nb\nd\n", "a\nB\nc\nd\nlast", "new\na\nB\nd\nlast"],
  ["a\nb\nc", "b\nc", "a\nb\nC", "b\nC"],
  ["a\nb\nc", "a\ninsert\nb\nc", "a\nB\nc", "a\ninsert\nB\nc"],
])("combines only disjoint changes relative to %j", (base, mine, theirs, both) => {
  expect(combineLines(base, mine, theirs)).toBe(both);
  expect(combineLines(base, theirs, mine)).toBe(both);
});

it.each([
  ["a\nb", "a\nB", "a\nC"],
  ["a\nb\n", "a\nb\nc", "a\nb\nd\n"],
  ["a\nb\n", "a\nb", "a\nb\nd\n"],
  ["a\nb\nc", "a\nc", "a\nB\nc"],
  ["a\nb", "a\nx\nb", "a\ny\nb"],
  ["a\nb\nc", "c", "a\nx\nb\nc"],
])("refuses overlapping replacements, deletions or insertions in %j", (base, mine, theirs) => {
  expect(combineLines(base, mine, theirs)).toBeNull();
  expect(combineLines(base, theirs, mine)).toBeNull();
});

it("matches CRLF imports against the browser's normalized input without losing the final newline", () => {
  expect(combineLines("one\r\ntwo\r\n", "ONE\ntwo\n", "one\r\nTWO\r\n")).toBe("ONE\nTWO\n");
});
