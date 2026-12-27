/**
 * Counts the statements a `staple` process reads with, keeping the total so far in the file
 * `STAPLE_TEST_STATEMENTS` names. Not the question whether a column is there (`hasColumn`,
 * `src/core/visibility.ts`): asked once a process, it says nothing of what a read costs.
 */
import { writeFileSync } from "node:fs";
import { StatementSync } from "node:sqlite";

let count = 0;
for (const method of ["all", "get", "iterate"]) {
  const run = StatementSync.prototype[method];
  StatementSync.prototype[method] = function (...args) {
    if (!this.sourceSQL.includes("pragma_table_info")) writeFileSync(process.env.STAPLE_TEST_STATEMENTS, String((count += 1)));
    return run.apply(this, args);
  };
}
