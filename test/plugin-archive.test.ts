import { gzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { readPluginArchive } from "../src/core/plugins/archive.js";

function entry(name: string, data = "", type = "0", prefix = "", size = Buffer.byteLength(data)): Buffer {
  const h = Buffer.alloc(512);
  h.write(name);
  h.write(size.toString(8).padStart(11, "0"), 124);
  h.fill(" ", 148, 156);
  h.write(type, 156);
  h.write("ustar", 257);
  h.write(prefix, 345);
  h.write(h.reduce((sum, b) => sum + b, 0).toString(8).padStart(6, "0") + "\0 ", 148);
  return Buffer.concat([h, Buffer.from(data), Buffer.alloc((512 - Buffer.byteLength(data) % 512) % 512)]);
}
function pax(text: string) {
  const tail = " " + text + "\n";
  let size = Buffer.byteLength(tail) + 1;
  while (Buffer.byteLength(size + tail) !== size) size = Buffer.byteLength(size + tail);
  return size + tail;
}
const tar = (...blocks: Buffer[]) => gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
const read = (...blocks: Buffer[]) => readPluginArchive(tar(...blocks), false);
it("reads ustar, global pax, pax path and size, GNU long names and strips exactly one source directory", () => {
  const long = "a".repeat(150);
  const bytes = tar(entry("global", pax("comment=test"), "g"), entry("root/", "", "5"),
    entry("a", "A", "0", "root/lib"), entry("pax", pax("path=root/b") + pax("size=1"), "x"),
    entry("old", "B", "0", "", 0), entry("././@LongLink", "root/" + long + "\0", "L"), entry("old", "C"));
  expect(readPluginArchive(bytes, true).map(f => [f.path, f.bytes.toString()])).toEqual([["lib/a", "A"], ["b", "B"], [long, "C"]]);
  expect(read(entry("x", "data", "\0"))[0]?.path).toBe("x");
  for (const bytes of [tar(entry("x")), tar(entry("a/x"), entry("b/y")), tar(entry("../x"))])
    expect(() => readPluginArchive(bytes, true)).toThrow();
});
it.each(["1", "2", "3", "4", "6", "7", "S", "K"])("rejects special tar type %s", type => {
  expect(() => read(entry("a", "", type))).toThrow();
});
it("refuses dangerous or ambiguous paths and metadata", () => {
  for (const path of ["../x", "dir/../x", "C:/x", "C:x", "\\\\share", "x\\y", "x\0y", "/abs", "x//y", "x:stream", "dir/.. /x", "NUL"])
    expect(() => read(entry(path)), path).toThrow();
  for (const [first, second] of [["a", "a"], ["a/x", "A/y"], ["a", "A"], ["a", "a/x"], ["a/x", "a"], ["é", "e\u0301"]])
    expect(() => read(entry(first!), entry(second!))).toThrow();
  for (const data of [pax("path=../x"), pax("GNU.sparse.size=1"), pax("size=-1"), "99 bad"])
    expect(() => read(entry("meta", data, "x"), entry("ok"))).toThrow();
  expect(() => read(entry("meta", "../x\0", "L"), entry("ok"))).toThrow();
});
it("rejects damaged checksums, missing end markers, truncated members and invalid gzip", () => {
  // Still a perfectly good name: only the checksum can tell that the header was altered.
  const bad = entry("a"); bad[0] = "b".charCodeAt(0);
  for (const input of [tar(bad), gzipSync(entry("a")), tar(entry("x", "a", "0", "", 3000)), Buffer.from("bad"),
    tar(entry("x"), Buffer.alloc(1024), entry("trailing"))])
    expect(() => readPluginArchive(input, false)).toThrow();
});
it("bounds compressed bytes, inflated bytes, extracted bytes and file count", () => {
  const mb = 1024 * 1024;
  for (const bytes of [Buffer.alloc(20 * mb + 1), gzipSync(Buffer.alloc(64 * mb)), tar(entry("large", "", "0", "", 51 * mb)),
    tar(...Array.from({ length: 5001 }, (_, i) => entry("f" + i)))])
    expect(() => readPluginArchive(bytes, false)).toThrow(/limit|large/i);
});
it("refuses embedded NULs and ambiguous overrides in pax metadata", () => {
  for (const data of [pax("path=renamed\0"), pax("path=first") + pax("path=second"), pax("size=5") + pax("size=0")])
    expect(() => read(entry("meta", data, "x"), entry("file"))).toThrow();
});
