/** What condition blocks ask, and which tickets can answer them. */
import { filledFields, isReadable, undescribed } from "./fields.js";
import type { ConditionBlock } from "./model.js";
import { flowBlock, PRIORITIES, type ConditionTest } from "./registry.js";

export interface TicketFacts {
  readonly kind: string;
  readonly priority: string;
  readonly labels: readonly string[];
}

/**
 * The block's test, or null when this build cannot judge it: an unknown block, a setting or option
 * it does not know, or one not filled in. Null is unverifiable, never true or false.
 */
export function conditionTest(condition: ConditionBlock): ConditionTest | null {
  const definition = condition.unknown ? undefined : flowBlock("condition", condition.kind);
  if (condition.unknown || !definition) return null;
  if (Object.keys(condition.extra ?? {}).length || undescribed(definition.fields, condition.fields).length) return null;
  const fields = filledFields(definition.fields, condition.fields);
  if (!definition.fields.every((descriptor) => isReadable(descriptor, fields[descriptor.key]))) return null;
  const test = definition.test(fields);
  return test?.anyOf.length ? test : null;
}

export function testHolds(test: ConditionTest, ticket: TicketFacts): boolean {
  const values = test.of === "label" ? ticket.labels : [ticket[test.of]];
  return values.some((value) => test.anyOf.includes(value)) !== (test.not === true);
}

/** The conditions of one path, all of which must hold. Null: one this build cannot judge. */
export type PathTests = readonly (ConditionTest | null)[];

/** Past this many tries the answer is "yes, perhaps": a path is only reported when it is certain. */
const TRIES = 10_000;

/**
 * Whether some ticket meets every test of `path` and slips past each `earlier` one by failing one
 * of its tests. `kinds` are all the task types there are; without them there can always be another.
 */
export function someTicketTakes(path: PathTests, earlier: readonly PathTests[] = [], kinds?: readonly string[]): boolean {
  const named = [path, ...earlier].flat().flatMap((test) => (test?.of === "kind" ? test.anyOf : []));
  let tickets: Tickets | null = { kind: [...(kinds ?? [""]), ...named], priority: PRIORITIES, withAny: [], without: [] };
  for (const test of path) if (test) tickets = tickets && narrowed(tickets, test, true);

  let tries = 0;
  const slipsPast = (left: Tickets, index: number): boolean => index === earlier.length || ++tries > TRIES
    || earlier[index]!.some((test) => {
      const next = test ? narrowed(left, test, false) : left;
      return next !== null && slipsPast(next, index + 1);
    });
  return tickets !== null && slipsPast(tickets, 0);
}

/** The tickets still possible. Labels are independent, so what is required and what is ruled out say it all. */
interface Tickets {
  readonly kind: readonly string[];
  readonly priority: readonly string[];
  readonly withAny: readonly (readonly string[])[];
  readonly without: readonly string[];
}

/** Those for which the test holds, or does not; null when there are none. */
function narrowed(tickets: Tickets, test: ConditionTest, holds: boolean): Tickets | null {
  const has = holds !== (test.not === true);
  if (test.of !== "label") {
    const left = tickets[test.of].filter((value) => test.anyOf.includes(value) === has);
    return left.length ? { ...tickets, [test.of]: left } : null;
  }
  const next = has ? { ...tickets, withAny: [...tickets.withAny, test.anyOf] } : { ...tickets, without: [...tickets.without, ...test.anyOf] };
  return next.withAny.every((labels) => labels.some((label) => !next.without.includes(label))) ? next : null;
}
