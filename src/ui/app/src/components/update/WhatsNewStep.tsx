/**
 * STEP 1, WHAT'S NEW: what every release since this computer's brought, newest first, beside what
 * installing it does here.
 *
 * Every title and sentence is the registry's text and is drawn as text: React escapes it, nothing
 * parses it, and a docs link exists only when its path passes `docsHref`.
 */
import { ArrowUpRight } from "lucide-react";
import { Details, StateChip } from "@/settings/page/blocks";
import { count } from "@/lib/plain-language";
import { CHANNEL_NAME, docsHref, impactLines, listText, registryHost, releaseDate, sizeText, versionText } from "@/lib/update-text";
import type { ReleaseNotes, UpdateStatus } from "@/lib/update-types";
import { cn } from "@/lib/utils";
import { CopyBlock } from "./parts";

/** Releases drawn whole; anything older is a list of titles. */
export const FULL_RELEASES = 3;
/** Highlights a release may show, whatever the registry sent. */
const HIGHLIGHTS = 5;

function Release({ release, latest, docsOrigin }: { release: ReleaseNotes; latest: boolean; docsOrigin: string }) {
  return (
    <section data-release={release.version} aria-label={versionText(release.version)}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pb-2">
        <h3 className="m-0 text-title font-semibold tabular-nums">{versionText(release.version)}</h3>
        {latest ? <StateChip tone="info">Latest</StateChip> : null}
        <span className="text-label text-text-tertiary">{releaseDate(release.date)}</span>
      </div>
      {release.highlights.length === 0 ? (
        <p className="m-0 text-body text-text-secondary">Fixes and small changes.</p>
      ) : (
        <ul className="m-0 list-none divide-y overflow-hidden rounded-lg border bg-surface-raised p-0">
          {release.highlights.slice(0, HIGHLIGHTS).map((highlight, at) => {
            const href = docsHref(docsOrigin, highlight.docsPath);
            return (
              // The area sits in a column of its own, so the eye can run down it.
              <li key={at} data-highlight="" className="grid grid-cols-[6.25rem_minmax(0,1fr)] gap-x-3 px-3 py-2.5 max-md:grid-cols-1 max-md:gap-y-1">
                <span className="mt-px inline-flex h-5 max-w-full items-center justify-self-start rounded-full border bg-surface-sunken px-2 text-label text-text-secondary">
                  <span className="truncate">{highlight.area}</span>
                </span>
                <div className="min-w-0">
                  <p className="m-0 text-body font-medium wrap-anywhere">{highlight.title}</p>
                  <p className="m-0 text-body text-text-secondary wrap-anywhere">
                    {highlight.summary}
                    {href ? (
                      <>
                        {" "}
                        <a
                          href={href}
                          target="_blank"
                          rel="noreferrer"
                          data-highlight-docs=""
                          aria-label={`Docs: ${highlight.title}`}
                          className="relative inline-flex items-center gap-0.5 rounded-sm whitespace-nowrap text-foreground underline decoration-border-strong underline-offset-2 before:absolute before:-inset-2 pointer-coarse:before:-inset-y-3 focus-ring"
                        >
                          Docs
                          <ArrowUpRight aria-hidden className="size-3" />
                        </a>
                      </>
                    ) : null}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Older releases, by title only. */
function EarlierReleases({ releases }: { releases: readonly ReleaseNotes[] }) {
  return (
    <div data-earlier-releases={releases.length}>
      <Details summary={count(releases.length, "earlier release")}>
        <ul className="m-0 list-none space-y-2 p-0 text-body">
          {releases.map((release) => (
            <li key={release.version} data-earlier-release={release.version} className="grid grid-cols-[6.25rem_minmax(0,1fr)] gap-x-3">
              <span className="truncate text-text-secondary tabular-nums">{versionText(release.version)}</span>
              <span className="min-w-0 wrap-anywhere">{release.highlights.map((highlight) => highlight.title).join(", ") || "Fixes and small changes"}</span>
            </li>
          ))}
        </ul>
      </Details>
    </div>
  );
}

/** "On this computer": derived from the release's own flags and what is here, never written by hand. */
function ImpactCard({ status }: { status: UpdateStatus }) {
  const { latest } = status;
  const size = latest?.dist.unpackedSize;
  const facts: [string, string, boolean?][] = [
    ...(size ? [["Size", `${sizeText(size)} unpacked`] as [string, string]] : []),
    ["From", registryHost(status.config.registry), true],
    ["Channel", latest ? CHANNEL_NAME[latest.channel] : ""],
  ];
  const actions = status.releases.flatMap((release) => release.manualActions);
  return (
    <aside aria-label="On this computer" data-update-impact="" className="h-fit rounded-lg border bg-surface-sunken p-4">
      <h3 className="m-0 text-body font-semibold">On this computer</h3>
      <ul className="mt-2 mb-0 list-none space-y-2.5 p-0 text-body text-text-secondary">
        {impactLines(status).map((line) => (
          <li key={line.key} data-impact={line.key} className="flex gap-2">
            <span aria-hidden className={cn("mt-[7px] size-1.5 shrink-0 rounded-full forced-color-adjust-none", line.warn ? "bg-[var(--plain-tight-fg)]" : "bg-text-tertiary")} />
            <span className="min-w-0 wrap-anywhere">
              <strong className="font-medium text-foreground">{line.lead}</strong>
              {line.rest}
            </span>
          </li>
        ))}
      </ul>
      {actions.length > 0 ? (
        <div data-manual-actions="" className="mt-3 border-t pt-3">
          <h4 className="m-0 text-label font-medium">Yours to do</h4>
          <ul className="mt-1.5 mb-0 list-none space-y-2.5 p-0 text-label text-text-secondary">
            {actions.map((action, at) => (
              <li key={at} className="wrap-anywhere">
                <span className="font-medium text-foreground">{action.title}</span>. {action.detail}
                {action.command ? <CopyBlock text={action.command} className="mt-1.5" /> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <dl className="mt-3 mb-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1 border-t pt-3 text-label">
        {facts.map(([label, value, mono]) => (
          <div key={label} className="contents">
            <dt className="text-text-tertiary">{label}</dt>
            <dd className={cn("m-0 wrap-anywhere text-text-secondary", mono && "font-mono")}>{value}</dd>
          </div>
        ))}
      </dl>
    </aside>
  );
}

/**
 * Whether the notes are the waiting releases' or the installed one's. A copy that cannot update itself
 * reads about the newer ones too: read only is about what the dialog can do, not what it can say.
 */
export const showsOffered = (status: UpdateStatus, readOnly: boolean): boolean => !readOnly || (status.available && !status.canSelfUpdate);

/** The line under the title: where this computer is, and what waits. */
export function whatsNewLine(status: UpdateStatus, readOnly: boolean): string {
  const have = `You have ${versionText(status.running.version)}.`;
  if (!showsOffered(status, readOnly) || !status.latest) return have;
  const waiting = status.releases.map((release) => versionText(release.version)).reverse();
  if (waiting.length < 2) return `${have} ${versionText(status.latest.version)} is waiting.`;
  return `${have} ${waiting.length} releases are waiting${waiting.length <= FULL_RELEASES ? `, ${listText(waiting)}` : `, up to ${waiting.at(-1)}`}.`;
}

export function WhatsNewStep({ status, readOnly }: { status: UpdateStatus; readOnly: boolean }) {
  const offered = showsOffered(status, readOnly);
  const releases = offered ? status.releases : status.installedReleases;
  const newest = offered ? status.latest?.version : status.running.version;
  const earlier = releases.slice(FULL_RELEASES);
  return (
    <div data-update-step="whats-new" className={cn("grid gap-6", !readOnly && "md:grid-cols-[minmax(0,1fr)_18.75rem]")}>
      <div className="min-w-0 space-y-6">
        {releases.length === 0 ? (
          <p className="m-0 text-body text-text-secondary">
            {newest ? `${versionText(newest)} came without release highlights.` : "No release highlights are stored on this computer yet."}
          </p>
        ) : null}
        {releases.slice(0, FULL_RELEASES).map((release) => (
          <Release key={release.version} release={release} latest={offered && release.version === newest} docsOrigin={status.docsOrigin} />
        ))}
        {earlier.length > 0 ? <EarlierReleases releases={earlier} /> : null}
      </div>
      {readOnly ? null : <ImpactCard status={status} />}
    </div>
  );
}
