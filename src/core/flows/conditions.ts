/** What a condition block asks, and whether a ticket or another condition answers it. */
import { filledFields } from "./fields.js";
import { isRawJson } from "./json-source.js";
import type { ConditionBlock } from "./model.js";
import { flowBlock, type ConditionTest } from "./registry.js";

export interface TicketFacts {
  readonly kind: string;
  readonly priority: string;
  readonly labels: readonly string[];
}

/** The block's test, or null when this build cannot judge it: an unknown block or setting. */
export function conditionTest(condition: ConditionBlock): ConditionTest | null {
  const definition = condition.unknown ? undefined : flowBlock("condition", condition.kind);
  if (condition.unknown || !definition || Object.values(condition.fields).some(isRawJson)) return null;
  return definition.test(filledFields(definition.fields, condition.fields));
}

export function testHolds(test: ConditionTest, ticket: TicketFacts): boolean {
  const values = test.of === "label" ? ticket.labels : [ticket[test.of]];
  return values.some((value) => test.anyOf.includes(value)) !== (test.not === true);
}

/** Whether every ticket `narrow` holds for is one `wide` holds for too. */
export function testImplies(narrow: ConditionTest, wide: ConditionTest): boolean {
  if (narrow.of !== wide.of || narrow.not !== wide.not || !narrow.anyOf.length || !wide.anyOf.length) return false;
  const [inner, outer] = narrow.not ? [wide, narrow] : [narrow, wide];
  return inner.anyOf.every((value) => outer.anyOf.includes(value));
}
