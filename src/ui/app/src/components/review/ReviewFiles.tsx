/**
 * THE CHANGE, NARROWED (DESIGN-SPEC §4.10 main column): the scope bar, then the files in what the
 * chosen tickets watch, then (with "Show all" on) the files outside it under their own divider,
 * folded. A file is a 32px header over its lines with two line-number gutters and a sign column.
 * A file too large to draw says so and points at the repository; a repository that is not on this
 * computer says that, and answers stay open.
 */
import { Check, ChevronDown, ChevronRight, Copy, ExternalLink } from "lucide-react";
import { useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import type { SourceChange, SourceChangeFile } from "@/lib/types";
import { cn } from "@/lib/utils";
import { nothingInScope, outsideWords, scopeWords, splitFiles, type Consumer } from "./review-model";

export function ReviewFiles({
  change,
  chosen,
  showAll,
  toggleAll,
  loading,
  desk,
}: {
  change?: SourceChange;
  chosen: Consumer[];
  showAll: boolean;
  toggleAll: () => void;
  loading: boolean;
  desk: boolean;
}) {
  if (!change) {
    return (
      <div className="flex flex-col gap-2 p-4" aria-hidden data-review-loading="">
        <Skeleton className="h-8" />
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-4 w-1/2" />
      </div>
    );
  }
  if (change.state === "not_here" || change.files === null) {
    return (
      <div className="flex flex-col gap-1 p-5 text-label" data-review-not-here={change.state}>
        <p className="m-0 font-medium">{change.state === "not_here" ? "Not on this computer" : "Not readable here"}</p>
        <p className="m-0 text-text-secondary">
          {change.state === "not_here"
            ? `The ${change.repo ?? "source's"} repository is not on this computer, so the change cannot be shown here. You can still record an answer.`
            : "The change could not be read on this computer. You can still record an answer."}
        </p>
      </div>
    );
  }
  const { inside, outside } = splitFiles(change.files);
  const several = chosen.length > 1;
  const nothing = nothingInScope(change, chosen.length ? chosen : []);
  const total = change.totalFiles ?? change.files.length;
  return (
    <div className={cn("min-w-0", loading && "opacity-70")} aria-busy={loading || undefined}>
      {chosen.length ? (
        <div className="sticky top-0 z-10 flex min-h-10 flex-wrap items-center gap-x-2 gap-y-1 border-b bg-surface-overlay px-4 py-1.5 text-label" data-review-scope="">
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-foreground" />
          <span className="min-w-0" data-review-scope-words="">{scopeWords(change, chosen)}</span>
          {change.watches.length ? (
            <span className={cn("min-w-0 truncate font-mono text-caption text-text-tertiary", !desk && "basis-full pl-3.5")}>{change.watches.join(", ")}</span>
          ) : null}
          {!change.watchesWholeSource && total > 0 ? (
            <label className="ml-auto flex shrink-0 cursor-pointer items-center gap-2 text-caption text-text-secondary">
              {desk ? `Show all ${total} files` : `All ${total}`}
              <button
                type="button"
                role="switch"
                aria-checked={showAll}
                aria-label={`Show all ${total} files`}
                onClick={toggleAll}
                className={cn("sr-switch focus-ring relative h-4 min-h-0 w-7 shrink-0 rounded-full border transition-colors", showAll ? "bg-foreground" : "bg-surface-hover")}
                data-review-show-all=""
              >
                <span aria-hidden className={cn("absolute top-px size-3 rounded-full transition-all", showAll ? "left-3 bg-background" : "left-px bg-text-tertiary")} />
              </button>
            </label>
          ) : null}
        </div>
      ) : null}
      {change.truncated ? (
        <p className="m-0 border-b px-4 py-1.5 text-caption text-text-tertiary">Showing the first {change.files.length} of {total} files.</p>
      ) : null}
      {nothing ? (
        <p className="m-0 px-4 py-6 text-label text-text-secondary" data-review-nothing="">{nothing}</p>
      ) : null}
      {total === 0 ? <p className="m-0 px-4 py-6 text-label text-text-secondary">No files changed between these revisions.</p> : null}
      <div>
        {inside.map((file, index) => (
          <FileCard key={file.path} file={file} openAtFirst={(desk || index === 0) && drawable(file)} />
        ))}
      </div>
      {showAll && outside.length > 0 ? (
        <>
          <p className="m-0 border-y bg-surface-sunken px-4 py-1 text-caption text-text-tertiary" data-review-outside="">{outsideWords(outside.length, several)}</p>
          {outside.map((file) => <FileCard key={file.path} file={file} openAtFirst={false} />)}
        </>
      ) : null}
    </div>
  );
}

/** A file opens at first when it has lines to draw, or a sentence in their place. */
const drawable = (file: SourceChangeFile) => !!file.hunks || file.tooLarge || file.binary || file.status === "mode";

/** `+18 -4`; a zero count is not shown, so a new file reads `+31`. */
function Counts({ file }: { file: SourceChangeFile }) {
  if (file.binary) return <span className="text-caption text-text-tertiary">binary</span>;
  return (
    <span className="flex shrink-0 gap-1.5 font-mono text-caption tabular-nums">
      {file.added ? <span className="sr-add">+{file.added}</span> : null}
      {file.removed ? <span className="sr-del">-{file.removed}</span> : null}
    </span>
  );
}

const STATUS_TAG: Partial<Record<SourceChangeFile["status"], string>> = { added: "new", deleted: "deleted", renamed: "renamed", mode: "mode" };

function FileCard({ file, openAtFirst }: { file: SourceChangeFile; openAtFirst: boolean }) {
  const [open, setOpen] = useState(openAtFirst);
  const Chevron = open ? ChevronDown : ChevronRight;
  const tag = STATUS_TAG[file.status];
  return (
    <div className="sr-file" data-review-file={file.path} data-in-scope={file.inScope ? "" : undefined}>
      <button type="button" className="sr-file-head focus-ring-inset" aria-expanded={open} onClick={() => setOpen(!open)} data-review-file-head="">
        <Chevron aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />
        <span className="min-w-0 flex-1 truncate font-mono text-caption">
          {file.oldPath && file.oldPath !== file.path ? (
            <>
              <span className="text-text-tertiary">{file.oldPath} → </span>
              {file.path}
            </>
          ) : (
            file.path
          )}
        </span>
        {tag ? <span className="shrink-0 rounded-full border px-1.5 text-[10px] text-text-tertiary">{tag}</span> : null}
        <Counts file={file} />
      </button>
      {open ? <FileBody file={file} /> : null}
    </div>
  );
}

function FileBody({ file }: { file: SourceChangeFile }) {
  if (file.tooLarge) return <TooLarge file={file} />;
  if (file.binary) return <p className="m-0 px-4 py-2 text-caption text-text-secondary">A binary file. Its contents are not shown.</p>;
  if (file.status === "mode" && !file.hunks?.length) return <p className="m-0 px-4 py-2 text-caption text-text-secondary">Only its file mode changed.</p>;
  if (file.status === "deleted" && !file.hunks) return <p className="m-0 px-4 py-2 text-caption text-text-secondary">Deleted{file.removed ? `, ${file.removed} lines` : ""}.</p>;
  if (!file.hunks) return <p className="m-0 px-4 py-2 text-caption text-text-secondary">Not drawn here. Too many files changed to draw them all.</p>;
  if (!file.hunks.length) return <p className="m-0 px-4 py-2 text-caption text-text-secondary">No line changes.</p>;
  return (
    <div className="sr-lines" role="table" aria-label={`Changes in ${file.path}`}>
      {file.hunks.map((hunk, h) => (
        <div key={h} role="rowgroup">
          <div className="sr-hunk" role="row">{hunk.header}</div>
          {hunk.lines.map((line, i) => (
            <div key={i} className="sr-line" data-sign={line.sign} role="row">
              <span className="sr-no" role="cell">{line.oldNo ?? ""}</span>
              <span className="sr-no" role="cell">{line.newNo ?? ""}</span>
              <span className="sr-sign" role="cell" aria-label={line.sign === "+" ? "added" : line.sign === "-" ? "removed" : undefined}>{line.sign === " " ? "" : line.sign}</span>
              <span role="cell">{line.text === "" ? " " : line.text}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/** `Too large to show here. Open it in the repository`, or the `git show` command to copy. */
function TooLarge({ file }: { file: SourceChangeFile }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (!file.tooLargeCommand) return;
    try {
      await navigator.clipboard.writeText(file.tooLargeCommand);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="flex flex-col gap-1.5 px-4 py-2 text-caption text-text-secondary" data-review-too-large="">
      <span>Too large to show here.</span>
      {file.tooLargeUrl ? (
        <a className="focus-ring inline-flex w-fit items-center gap-1 rounded-sm text-foreground underline-offset-2 hover:underline" href={file.tooLargeUrl} target="_blank" rel="noreferrer">
          Open it in the repository <ExternalLink aria-hidden className="size-3" />
        </a>
      ) : null}
      {file.tooLargeCommand ? (
        <span className="flex min-w-0 items-center gap-2">
          <code className="min-w-0 truncate rounded bg-surface-sunken px-1.5 py-0.5 font-mono">{file.tooLargeCommand}</code>
          <button type="button" className="focus-ring inline-flex shrink-0 items-center gap-1 rounded-sm hover:text-foreground" onClick={() => void copy()} aria-label="Copy the command">
            {copied ? <Check aria-hidden className="size-3" /> : <Copy aria-hidden className="size-3" />}
            {copied ? "Copied" : "Copy"}
          </button>
        </span>
      ) : null}
    </div>
  );
}
