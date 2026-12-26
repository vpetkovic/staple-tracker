/**
 * The id of a flow version: `fv_` and the SHA-256, in hex, of its stored form as UTF-8. Two
 * devices that publish the same text mint the same id, and an id never depends on the order in
 * which versions were published. It names the text, not the flow: two flows can hold the same one.
 *
 * Hash the text that is stored. Serializing a flow again can give another text once this build has
 * migrated it. Apart from the rest of the folder because it needs Node.
 */
import { createHash } from "node:crypto";

export function flowVersionId(stored: string): string {
  return `fv_${createHash("sha256").update(stored, "utf8").digest("hex")}`;
}
