/**
 * Shared detail primitives. Both the frame and every tab import from here, so the detail
 * reads as one design. Add to these; do not rename them.
 */
export { RelativeTime, useNow } from "./RelativeTime";
export { formatDuration, formatExact, formatRelative, formatStamp, type RelativeTimeOptions } from "./relative-time";
export { PersonChip, PersonDisc, actorLabel, isWebAppActor, type PersonKind } from "./PersonChip";
export { MemberChip } from "./MemberChip";
export {
  DetailCard,
  DetailEmptyState,
  DetailNotice,
  DetailNotice as Notice,
  DetailQuote,
  DetailQuote as Quote,
  DetailRow,
  DetailRow as Row,
  DetailRows,
  FACT_CARET_CLASS,
  FACT_CLASS,
  FactItem,
  FactSeparator,
  FactText,
  FactsLine,
  SectionHeading,
  Stat,
  StatGroup,
  type NoticeTone,
} from "./layout";
export { cn } from "./cn";
export { PERSON_KEY, personActor, readPersonName, rememberPersonName } from "./person";
export { SEEN_FILTER_KEY } from "./person";
