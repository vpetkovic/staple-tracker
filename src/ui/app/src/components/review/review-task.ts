/**
 * A REVIEW TICKET (DESIGN-SPEC §4.11): the task Staple files in a ticket's workspace to check it
 * against a source's new revision (`origin_kind = 'source_review'`). Its `origin_id` names the
 * ticket it checks and the source: `<consumer issue id>/<source repository id>/<source issue id>`.
 * Opening one opens the source review on the ticket it checks, read from that ticket's Behind card.
 */
import { getIssue } from "@/lib/api";
import { openReview } from "./SeeWhatChanged";

export const SOURCE_REVIEW_ORIGIN = "source_review";

/** Whether a row or ticket is a review ticket. */
export const isReviewTask = (row: { originKind?: string | null }) => row.originKind === SOURCE_REVIEW_ORIGIN;

/** The ticket a review checks and the source's key (`<repository id>/<issue id>`), from its `origin_id`. */
export function parseReviewOrigin(originId: string | null | undefined): { consumerId: string; sourceKey: string } | null {
  const parts = (originId ?? "").split("/");
  if (parts.length !== 3 || parts.some((part) => !part)) return null;
  return { consumerId: parts[0]!, sourceKey: `${parts[1]}/${parts[2]}` };
}

/**
 * Open the source review a review ticket asks for. Resolves the ticket it checks and the source
 * from that ticket's notices; when it cannot (an older server, a source no longer behind), it
 * opens the review ticket itself with `fallback` and says false.
 */
export async function openReviewTask(
  row: { originId?: string | null; workspace?: string | null; identifier: string },
  workspace: string,
  fallback: () => void,
): Promise<boolean> {
  const origin = parseReviewOrigin(row.originId);
  if (!origin) {
    fallback();
    return false;
  }
  try {
    const ws = row.workspace || workspace;
    const detail = await getIssue({ ws, ref: origin.consumerId });
    const notice = (detail.coordination?.notices ?? []).find(
      (item) => "source" in item && item.source && item.source.key === origin.sourceKey && item.link?.verb === "see_changes",
    );
    if (!notice || !("source" in notice) || !notice.source) {
      fallback();
      return false;
    }
    openReview({
      source: { ref: notice.source.ref, workspace: notice.source.workspace },
      to: notice.kind === "may_be_behind" ? null : notice.revision?.to ?? null,
      for: [{ ref: detail.issue.identifier, workspace: detail.workspace }],
    });
    return true;
  } catch {
    fallback();
    return false;
  }
}
