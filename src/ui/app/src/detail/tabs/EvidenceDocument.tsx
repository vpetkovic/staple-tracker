/**
 * A document an agent wrote as base64 evidence, shown as the file it holds, in place.
 *
 * The server has already decoded the body and checked it against the SHA-256 and the media type
 * it claims (`core/legacy-evidence.ts`). A verified one is drawn as a figure with its file name,
 * size and a download, and its check as one quiet line. Anything else is a blocked notice that
 * says what is wrong, and is never shown as an image. Either way the raw text is one disclosure
 * away, because it is still the document.
 *
 * Evidence that compares (`evidence-before-png` beside `evidence-after-png`) reads as a pair:
 * the other side is drawn next to this one on a desk, and under it in a narrow column.
 */
import { useEffect, useState } from "react";
import { Download, ImageIcon, ShieldCheck, TriangleAlert } from "lucide-react";
import { ApiError, fetchDocumentFile, getDocument } from "@/lib/api";
import type { DocumentEvidence, IssueDocument } from "@/lib/types";
import { DetailNotice, cn } from "../parts";
import { fileGroupId, formatFileSize } from "./files";

type Side = "before" | "after";

const SIDE_PATTERN = /(^|[-_.])(before|after)(?=$|[-_.])/i;

/** Which side of a comparison a key is, from a `before` or `after` word in it. */
export function evidenceSide(key: string): Side | null {
  const match = SIDE_PATTERN.exec(key);
  return match ? (match[2]!.toLowerCase() as Side) : null;
}

/** The document on the other side of a before/after pair, when this issue has it. */
export function evidencePartnerKey(key: string, keys: readonly string[]): string | null {
  const side = evidenceSide(key);
  if (!side) return null;
  const other = key.replace(SIDE_PATTERN, (_whole, lead: string, word: string) => {
    const swapped = side === "before" ? "after" : "before";
    return `${lead}${word === word.toUpperCase() ? swapped.toUpperCase() : swapped}`;
  });
  return other !== key && keys.includes(other) ? other : null;
}

const SIDE_WORDS: Record<Side, string> = { before: "Before", after: "After" };

/** The bytes of one verified evidence document, as an object URL that is released on change. */
function useEvidenceUrl(workspace: string, issueRef: string, docKey: string, revision: number, verified: boolean) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!verified) return;
    let cancelled = false;
    let held: string | null = null;
    setUrl(null);
    setError(null);
    fetchDocumentFile({ ws: workspace, ref: issueRef, key: docKey, revision })
      .then((file) => {
        if (cancelled) return;
        held = URL.createObjectURL(new Blob([file.bytes], { type: file.contentType.split(";")[0]!.trim() }));
        setUrl(held);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof ApiError || err instanceof Error ? err.message : "This file could not be loaded.");
      });
    return () => {
      cancelled = true;
      if (held) URL.revokeObjectURL(held);
    };
  }, [verified, workspace, issueRef, docKey, revision]);
  return { url, error };
}

function download(url: string, filename: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
}

/**
 * One verified file as a figure: the picture (or player, or PDF) in a hairline frame, then its
 * caption, Before or After where it is one side of a pair, the file name, the size and Download.
 */
function EvidenceFigure({
  workspace,
  issueRef,
  docKey,
  revision,
  evidence,
  name,
  side,
  paired,
}: {
  workspace: string;
  issueRef: string;
  docKey: string;
  revision: number;
  evidence: DocumentEvidence;
  name: string;
  side: Side | null;
  paired: boolean;
}) {
  const { url, error } = useEvidenceUrl(workspace, issueRef, docKey, revision, true);
  const kind = evidence.mediaType ? fileGroupId(evidence.mediaType) : "other";
  const frame = "w-full rounded-[10px] border border-border bg-surface-sunken";
  return (
    <figure className="m-0 min-w-0" data-evidence-figure={side ?? ""}>
      {error ? (
        <p className={cn(frame, "m-0 flex min-h-24 items-center justify-center px-4 text-center text-body text-text-secondary")}>{error}</p>
      ) : !url ? (
        // The frame is reserved while the bytes arrive, so nothing below it jumps.
        <div aria-hidden className={cn(frame, paired ? "aspect-[16/10]" : "aspect-[16/9]", "motion-safe:animate-pulse")} />
      ) : kind === "images" ? (
        <img src={url} alt={side ? `${SIDE_WORDS[side]}: ${name}` : name} className={cn(frame, "block max-h-[75vh] object-contain", paired && "object-top")} />
      ) : kind === "videos" ? (
        <video controls preload="metadata" src={url} className={frame}>
          {evidence.filename}
        </video>
      ) : kind === "pdfs" ? (
        <iframe title={name} src={url} className={cn(frame, "min-h-[70vh] bg-card")} />
      ) : (
        <div className={cn(frame, "flex min-h-24 items-center justify-center text-body text-text-secondary")}>No preview for this kind of file.</div>
      )}
      <figcaption className="mt-1.5 flex min-w-0 items-center gap-1.5 text-label text-text-secondary">
        {side ? <span className="shrink-0 font-medium text-foreground">{SIDE_WORDS[side]}</span> : <ImageIcon aria-hidden className="size-3.5 shrink-0" />}
        {side ? <span aria-hidden className="text-text-tertiary">·</span> : null}
        <span className="min-w-0 truncate" title={evidence.filename}>
          {evidence.filename}
        </span>
        <span aria-hidden className="text-text-tertiary">·</span>
        <span className="shrink-0 tabular-nums">{formatFileSize(evidence.size ?? 0)}</span>
        <button
          type="button"
          disabled={!url}
          onClick={() => url && download(url, evidence.filename)}
          className="focus-ring relative ml-auto inline-flex h-7 pointer-coarse:min-h-0 shrink-0 items-center gap-1.5 rounded-md px-2 text-label text-text-secondary hover:bg-surface-hover hover:text-foreground disabled:opacity-50 pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-2 pointer-coarse:before:content-['']"
        >
          <Download aria-hidden className="size-3.5" />
          Download
        </button>
      </figcaption>
    </figure>
  );
}

/**
 * The other side of a pair: its document is read for its evidence, and drawn only when that is a
 * verified file too. A failed or unverified partner leaves this side alone, as if unpaired.
 */
function PartnerFigure({ workspace, issueRef, docKey, name, side }: { workspace: string; issueRef: string; docKey: string; name: string; side: Side }) {
  // undefined while it is read; null when it could not be.
  const [doc, setDoc] = useState<IssueDocument | null | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    setDoc(undefined);
    getDocument({ ws: workspace, ref: issueRef, key: docKey })
      .then((found) => {
        if (!cancelled) setDoc(found);
      })
      .catch(() => {
        if (!cancelled) setDoc(null);
      });
    return () => {
      cancelled = true;
    };
  }, [workspace, issueRef, docKey]);
  if (doc === undefined) return <div aria-hidden className="aspect-[16/10] w-full motion-safe:animate-pulse rounded-[10px] border border-border bg-surface-sunken" data-evidence-partner-pending="" />;
  const evidence = doc?.evidence;
  if (!doc || !evidence || evidence.status !== "verified" || evidence.mediaType === null) return null;
  return <EvidenceFigure workspace={workspace} issueRef={issueRef} docKey={docKey} revision={doc.revision} evidence={evidence} name={name} side={side} paired />;
}

export function EvidenceDocument({
  workspace,
  issueRef,
  docKey,
  revision,
  evidence,
  name,
  body,
  partner,
}: {
  workspace: string;
  issueRef: string;
  docKey: string;
  revision: number;
  evidence: DocumentEvidence;
  name: string;
  body: string;
  /** The key of the other side of a before/after pair (`evidencePartnerKey`), when there is one. */
  partner?: { key: string; name: string } | null;
}) {
  const verified = evidence.status === "verified" && evidence.mediaType !== null;
  const side = evidenceSide(docKey);
  const paired = verified && Boolean(partner) && side !== null;
  const own = verified ? (
    <EvidenceFigure workspace={workspace} issueRef={issueRef} docKey={docKey} revision={revision} evidence={evidence} name={name} side={paired ? side : null} paired={paired} />
  ) : null;
  const other =
    paired && partner && side ? (
      <PartnerFigure workspace={workspace} issueRef={issueRef} docKey={partner.key} name={partner.name} side={side === "before" ? "after" : "before"} />
    ) : null;

  return (
    <div data-evidence-document={evidence.status} className="min-w-0 space-y-4">
      {verified ? (
        <div className="flex min-w-0 items-start gap-1.5 text-label text-text-secondary">
          <ShieldCheck aria-hidden className="mt-px size-3.5 shrink-0" />
          <p className="m-0 min-w-0 flex-1">
            Evidence file stored in this document as base64. SHA-256 verified.
            <span className="block truncate font-mono text-text-tertiary" title={evidence.sha256 ?? ""}>
              {evidence.mediaType} · {evidence.sha256}
            </span>
          </p>
        </div>
      ) : (
        <DetailNotice
          tone="blocked"
          role="alert"
          icon={<TriangleAlert />}
          title={`Not verified. This document says it holds a ${evidence.declaredMediaType} file, but the check failed.`}
          detail={evidence.problem}
        />
      )}

      {paired ? (
        // Before reads first, whichever side is open.
        <div className="@container min-w-0">
          <div className="grid min-w-0 grid-cols-1 gap-4 @lg:grid-cols-2" data-evidence-pair="">
            {side === "before" ? (
              <>
                {own}
                {other}
              </>
            ) : (
              <>
                {other}
                {own}
              </>
            )}
          </div>
        </div>
      ) : (
        own
      )}

      <details className="group/raw">
        <summary className="focus-ring -ml-2 inline-flex h-7 cursor-pointer list-none items-center gap-1 rounded-md px-2 text-label text-text-secondary hover:bg-surface-hover hover:text-foreground [&::-webkit-details-marker]:hidden">
          Raw document text ({formatFileSize(new TextEncoder().encode(body).byteLength)})
        </summary>
        <pre className="mt-2 max-h-80 overflow-auto rounded-[10px] border border-border bg-surface-sunken px-3 py-2.5 font-mono text-label whitespace-pre-wrap text-text-secondary [overflow-wrap:anywhere]">
          {body}
        </pre>
      </details>
    </div>
  );
}
