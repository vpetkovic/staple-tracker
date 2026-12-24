/**
 * UPDATING, over the whole page, while the server is away for an update it announced.
 *
 * It is not Reconnecting. Reconnecting is a server that stopped answering and nobody knows why: a
 * small amber word on the rail, and the page stays usable. Here the page knows which version is
 * starting and that it will reload by itself, so it says that once, calmly, and offers nothing to
 * press, because there is nothing to do. Past 45 seconds it says it is taking longer than usual and
 * what to run.
 */
import { Check, LoaderCircle } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useUpdateState, type UpdateView } from "@/lib/update";
import { elapsedText, isOlder, versionText } from "@/lib/update-text";
import { Details } from "@/settings/page/blocks";

export const SLOW_AFTER_MS = 45_000;

/** The last three steps, and which one it is on. */
export function overlaySteps({ runtime, state, restart }: UpdateView, address: string): { label: string; done: boolean }[] {
  const target = restart?.targetVersion ?? null;
  const checking = state === "checking_health";
  const switched = checking || state === "restarting" || (target !== null && runtime?.selectedVersion === target);
  return [
    { label: `Runtime switched to ${target ? versionText(target) : "the new version"}`, done: switched },
    { label: `Starting the server on ${address}`, done: checking },
    { label: "Health check", done: false },
  ];
}

/** The runtime being started is the one an update came from: the update did not hold, and Staple is undoing it. */
export function goingBack({ restart, progress }: UpdateView): boolean {
  return !!restart?.targetVersion && !!progress && progress.targetVersion !== restart.targetVersion;
}

export function UpdatingOverlayView({ view, address, elapsedMs }: { view: UpdateView; address: string; elapsedMs: number }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const target = view.restart?.targetVersion;
  const undone = goingBack(view);
  // A person's own roll back names an older version too, and nothing failed.
  const back = undone || (!!target && isOlder(target, view.restart!.fromVersion));
  const slow = elapsedMs >= SLOW_AFTER_MS;
  const steps = overlaySteps(view, address);
  const now = steps.findIndex((step) => !step.done);
  return (
    <div data-updating-overlay="" className="staple-update-cover fixed inset-0 z-[100] flex items-center justify-center bg-scrim p-4 backdrop-blur-[8px] [pointer-events:auto]">
      <div className="w-[26.25rem] max-w-full rounded-xl border bg-surface-overlay p-6 shadow-xl">
        <div role="status" aria-live="assertive">
          <h2 ref={heading} tabIndex={-1} className="m-0 text-heading font-semibold tabular-nums outline-none">
            {back ? "Going back" : "Updating"} to {target ? versionText(target) : "the new version"}
          </h2>
          <p className="mt-1 mb-0 text-body text-text-secondary">
            {undone
              ? "The new version did not pass its health check. This page reloads by itself."
              : "Staple is restarting on this computer. This page reloads by itself when it is ready."}
          </p>
        </div>
        {/* The steps are drawn, not announced: the sentence above already said what happens. */}
        <ol className="mt-4 mb-0 flex list-none flex-col gap-2 p-0 text-body">
          {steps.map((step, at) => (
            <li key={step.label} data-step={step.done ? "done" : at === now ? "current" : "pending"} className="flex items-center gap-2.5 text-text-tertiary data-[step=current]:font-medium data-[step=current]:text-foreground">
              <span className="flex size-4 shrink-0 items-center justify-center">
                {step.done ? (
                  <Check aria-label="Done" className="size-4 text-[var(--plain-ok-fg)]" />
                ) : at === now ? (
                  <LoaderCircle aria-label="Working" className="size-4 text-[var(--status-task-in_progress)] motion-safe:animate-spin" />
                ) : (
                  <span aria-hidden className="size-1.5 rounded-full bg-border-strong" />
                )}
              </span>
              <span className="min-w-0 wrap-anywhere">{step.label}</span>
            </li>
          ))}
        </ol>
        <p data-updating-elapsed="" className="mt-4 mb-0 text-label text-text-tertiary tabular-nums">
          {slow ? "Taking longer than usual" : "Usually under 30 seconds"} · {elapsedText(elapsedMs)} so far
        </p>
        {slow ? (
          <Details summary="Show details" className="mt-2">
            <p className="m-0 text-label text-text-secondary">
              On the computer that runs Staple, open a terminal and run <code className="font-mono">staple install status</code>. It says which version is selected and how to start it. Your workspaces are where they were.
            </p>
          </Details>
        ) : null}
      </div>
    </div>
  );
}

export function UpdatingOverlay({ address }: { address: string }) {
  const view = useUpdateState();
  const since = view.restart?.since ?? null;
  const [now, setNow] = useState(() => Date.now());
  const shown = since !== null;
  useEffect(() => {
    if (!shown) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [shown]);
  // Before the heading takes the focus: a dialog that still traps it would take it back.
  useLayoutEffect(() => {
    if (!shown) return;
    // A dialog or sheet open over the page is drawn beside the app's root, where the shell's own `inert` does not reach.
    const root = document.getElementById("root");
    const covered = [...document.body.children].filter((node) => node !== root && !node.hasAttribute("inert"));
    for (const node of covered) node.setAttribute("inert", "");
    return () => {
      for (const node of covered) node.removeAttribute("inert");
    };
  }, [shown]);
  if (since === null) return null;
  return <UpdatingOverlayView view={view} address={address} elapsedMs={Math.max(0, now - since)} />;
}
