/** Counts the statements a `staple` process reads with, keeping the total so far in the file `STAPLE_TEST_STATEMENTS` names. */
import { writeFileSync } from "node:fs";
import { StatementSync } from "node:sqlite";

let count = 0;
for (const method of ["all", "get", "iterate"]) {
  const run = StatementSync.prototype[method];
  StatementSync.prototype[method] = function (...args) {
    count += 1;
    writeFileSync(process.env.STAPLE_TEST_STATEMENTS, String(count));
    return run.apply(this, args);
  };
}
