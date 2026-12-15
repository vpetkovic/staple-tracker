/**
 * Adding, finding and locating a workspace, from the page: one dialog, four ways in as tabs
 * ("From a folder", "Without a folder", "Find in a folder", "From a link"), and Locate in the
 * same frame with no tabs. Opened through `openWorkspaceDialog` (lib/shell-events.ts) from the
 * switcher's footer, the palette, the Workspaces page and the first run.
 *
 * On a desk it is 920 by 640: the left pane is what you point at (the folders of the computer
 * that runs Staple), the right pane is what Staple will do about it, read from disk without
 * writing, and the footer's button says the verb. The preview is on screen before the button
 * can be pressed, so the preview step and the confirm step both exist and neither costs a page
 * turn. On a phone the same two sides are two steps of one full-height sheet.
 *
 * The consent model is the server's: inspect writes nothing and mints a ticket bound to what it
 * showed; add and locate act only on that ticket and refuse (409) when the folder or the list
 * changed in between. After adding, the dialog stays, and its right pane is the proof.
 *
 * "From a link" takes the pasted share link and hands it to the join dialog
 * (components/join/LinkJoinMount.tsx), which previews it exactly as `?join=<link>` would.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { shareLinkOf } from "@/components/join/LinkJoinMount";
import { Input } from "@/components/ui/input";
import { PHONE_SHEET_CLASS } from "@/components/CreateIssueDialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Notice } from "@/settings/page/blocks";
import { addInspectedWorkspace, ApiError, listHostFolders, locateInspectedWorkspace, type WorkspaceInspectAsk } from "@/lib/api";
import { describeRefusal } from "@/lib/refusal";
import { useSessionNav } from "@/lib/session";
import { openJoinLink, type WorkspaceDialogRequest } from "@/lib/shell-events";
import { useReturnFocus } from "@/lib/return-focus";
import { whenHistoryIsFree } from "@/lib/back-to-close";
import { useIsDesk } from "@/lib/use-media";
import { cn } from "@/lib/utils";
import { verdictWords, type VerdictAction } from "@/lib/workspace-text";
import type { WorkspaceAddResult, WorkspaceVerdict } from "@/lib/types";
import { FolderBrowser, useFolderBrowser } from "./FolderBrowser";
import { CheckingPane, CreatedPane, Eyebrow, PreviewRegion, useInspect, VerdictPane, type CreatedView, type PreviewChoices } from "./InspectPreview";
import { DiscoverPane, discoverFooter, useDiscover } from "./DiscoverResults";
import { baseName, parentPath, parseTyped } from "./workspace-dialog-model";

type Tab = "folder" | "global" | "find" | "link";

export const WORKSPACE_TABS: ReadonlyArray<{ key: Tab; label: string; short: string }> = [
  { key: "folder", label: "From a folder", short: "Folder" },
  { key: "global", label: "Without a folder", short: "No folder" },
  { key: "find", label: "Find in a folder", short: "Find" },
  { key: "link", label: "From a link", short: "Link" },
];

/** The dialog's title and the sentence under it, for each way in. Pure, so the words are pinned without a DOM. */
export function workspaceDialogTitle(request: WorkspaceDialogRequest): { title: string; description: string } {
  if (request.mode === "locate") return { title: `Locate ${request.slug}`, description: "Show Staple where this workspace is now." };
  return { title: "Add workspace", description: "Point at a folder on the computer that runs Staple, and see what Staple will do before anything is written." };
}

/**
 * Where the focus goes when the dialog closes: where it was when it opened, else the workspace
 * switcher's trigger. The switcher's "Add workspace…" row is gone by the time the dialog closes
 * (its list closed to open this), and the focus must not fall to the page's body.
 */
function useFocusBack(): (event: Event) => void {
  const back = useReturnFocus(true);
  return (event) => {
    back(event);
    if (event.defaultPrevented) return;
    const trigger = document.querySelector<HTMLElement>("button[data-workspace-switcher]");
    if (!trigger) return;
    event.preventDefault();
    trigger.focus();
  };
}

/** A filled verb that stays in the tab order when it cannot be pressed (`aria-disabled`), described by the footer's sentence. */
const VERB_OFF = "aria-disabled:cursor-not-allowed aria-disabled:bg-muted aria-disabled:text-text-tertiary aria-disabled:shadow-none aria-disabled:hover:bg-muted";

function Verb({ label, enabled, onPress, describedBy, verbRef, wide = false, autoFocus = false, busy = false }: { label: string; enabled: boolean; onPress: () => void; describedBy?: string; verbRef?: React.Ref<HTMLButtonElement>; wide?: boolean; autoFocus?: boolean; busy?: boolean }) {
  return (
    <Button
      ref={verbRef}
      type="button"
      data-workspace-verb
      aria-disabled={!enabled || busy || undefined}
      aria-busy={busy || undefined}
      aria-describedby={describedBy}
      autoFocus={autoFocus}
      onClick={() => {
        if (enabled && !busy) onPress();
      }}
      className={cn("h-9", VERB_OFF, wide && "w-full")}
    >
      {label}
    </Button>
  );
}

interface FrameProps {
  left: ReactNode;
  right: ReactNode;
  /** The consent sentence, the footer's left side. */
  sentence: ReactNode;
  sentenceId: string;
  /** The footer's buttons, right side (a desk), or the preview step's (a phone). */
  buttons: ReactNode;
  /** Drawn at the footer's start instead of the sentence (Done, after adding). */
  start?: ReactNode;
  /** A phone's first step: the line naming the verdict, and the button to the second. */
  phoneChoose?: { line: ReactNode; button: ReactNode };
  phoneStep?: "choose" | "preview";
  onBack?: () => void;
}

/** The two panes and the footer: side by side on a desk, two steps of one sheet on a phone. */
function Frame({ left, right, sentence, sentenceId, buttons, start, phoneChoose, phoneStep = "choose", onBack }: FrameProps) {
  const desk = useIsDesk();
  if (!desk && phoneChoose) {
    const choosing = phoneStep === "choose";
    return (
      <>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pt-3 pb-3">
          {choosing ? (
            left
          ) : (
            <>
              <button type="button" data-workspace-back onClick={onBack} className="flex h-11 items-center gap-1.5 self-start rounded-md text-body text-text-secondary focus-ring">
                <ArrowLeft aria-hidden className="size-4" />
                Back
              </button>
              {right}
            </>
          )}
        </div>
        <footer data-workspace-footer className="flex shrink-0 flex-col gap-2 border-t px-4 pt-3">
          {choosing ? (
            <>
              <p data-phone-verdict className="m-0 truncate text-label text-text-secondary">
                {phoneChoose.line}
              </p>
              {phoneChoose.button}
            </>
          ) : (
            <>
              <p id={sentenceId} className="m-0 text-label text-text-tertiary">
                {sentence}
              </p>
              <div className="flex flex-col gap-2 [&>button]:w-full">
                {buttons}
                {start}
              </div>
            </>
          )}
        </footer>
      </>
    );
  }
  return (
    <>
      <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] max-md:grid-rows-none max-md:overflow-y-auto md:grid-cols-2 md:divide-x">
        <div data-workspace-left className="flex min-h-0 flex-col px-6 pt-4 pb-2 max-md:px-4">
          {left}
        </div>
        <div data-workspace-right className="flex min-h-0 flex-col overflow-y-auto p-5 max-md:px-4">
          {right}
        </div>
      </div>
      <footer data-workspace-footer className="flex min-h-14 shrink-0 items-center gap-3 border-t px-6 py-2.5 max-md:flex-col max-md:items-stretch max-md:px-4">
        {start ?? (
          <p id={sentenceId} className="m-0 min-w-0 flex-1 text-label text-text-tertiary">
            {sentence}
          </p>
        )}
        <div className={cn("flex shrink-0 items-center gap-2", start && "ml-auto")}>{buttons}</div>
      </footer>
    </>
  );
}

function CancelButton({ onClose }: { onClose: () => void }) {
  return (
    <Button type="button" variant="ghost" className="h-9" onClick={onClose}>
      Cancel
    </Button>
  );
}

/** The files an add wrote, from what the preview listed and what the add said it did. */
export function writtenFiles(verdict: WorkspaceVerdict, result: Pick<WorkspaceAddResult, "created" | "guideWritten" | "gitignoreWritten" | "migrated">): CreatedView["files"] {
  const files: CreatedView["files"] = [];
  const of = (role: "database" | "guide" | "gitignore") => verdict.writes.find((w) => w.role === role)?.path;
  if (result.created) {
    const db = of("database") ?? verdict.workspace?.dbPath;
    if (db) files.push({ path: db, role: "database" });
  } else if (result.migrated && verdict.migration) {
    files.push({ path: verdict.migration.to, role: "database" });
  }
  const guide = of("guide");
  if (result.guideWritten && guide) files.push({ path: guide, role: "guide" });
  const ignore = of("gitignore");
  if (result.gitignoreWritten && ignore) files.push({ path: ignore, role: "gitignore" });
  return files;
}

/** One line naming a verdict, for a phone's first step: "vitness · New workspace (VIT)". */
export function phoneVerdictLine(verdict: WorkspaceVerdict): string {
  const words = verdictWords(verdict);
  if (words.fieldError) return words.fieldError;
  const ws = verdict.workspace ?? verdict.redirect?.workspace ?? null;
  return ws ? `${ws.slug} · ${words.eyebrow} (${ws.prefix})` : words.eyebrow;
}

/** What a refused add or locate says, and whether the preview is worth asking again. */
function refusalOf(error: unknown): { message: string; stale: boolean } {
  const stale = error instanceof ApiError && (error.status === 409 || error.detail?.["reason"] === "consent_expired");
  return { message: describeRefusal(error).message, stale };
}

/** "From a folder", and Locate (`locate` names the listed workspace to find). */
function FolderFlow({ locate, onClose, onWithoutFolder, verbRef }: { locate: string | null; onClose: () => void; onWithoutFolder: () => void; verbRef: React.Ref<HTMLButtonElement> }) {
  const session = useSessionNav();
  const desk = useIsDesk();
  const sentenceId = useId();
  const browser = useFolderBrowser("~");
  const [done, setDone] = useState<CreatedView | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [step, setStep] = useState<"choose" | "preview">("choose");
  const target = done ? null : browser.target;
  // The choices belong to one target: pointing elsewhere starts again from the defaults.
  const [held, setHeld] = useState<{ target: string | null; choices: PreviewChoices; nested: boolean }>({ target: null, choices: { gitignore: true, migrate: false, name: "" }, nested: false });
  const fresh = held.target === target;
  const choices = fresh ? held.choices : { gitignore: true, migrate: false, name: "" };
  const nested = fresh ? held.nested : false;
  const setChoices = (next: Partial<PreviewChoices>) => setHeld({ target, choices: { ...choices, ...next }, nested });

  useEffect(() => setFailure(null), [target]);

  const ask: WorkspaceInspectAsk | null = useMemo(() => {
    if (!target || parseTyped(target).kind !== "path") return null;
    if (locate) return { intent: "locate", path: target, target: locate };
    const name = choices.name.trim();
    return { intent: "add", path: target, ...(name ? { slug: name } : {}), ...(nested ? { nested: true } : {}) };
  }, [target, locate, choices.name, nested]);
  const inspect = useInspect(ask, nonce);
  const verdict = inspect.kind === "ready" ? inspect.verdict : null;
  const words = verdict ? verdictWords(verdict, { migrate: choices.migrate }) : null;
  const fieldError = words?.fieldError ?? (inspect.kind === "error" ? inspect.message : null);

  const browseTo = useCallback((path: string) => {
    const parent = parentPath(path);
    if (parent === null) browser.browse(path);
    else browser.browse(parent, baseName(path));
    setStep("choose");
  }, [browser]);

  const act = (action: VerdictAction) => {
    if (action.kind === "open") {
      session.setWs(action.slug);
      onClose();
      return;
    }
    if (action.kind === "browse") {
      browseTo(action.path);
      return;
    }
    if (action.kind !== "confirm" || !verdict || inspect.kind !== "ready" || !inspect.ticket) return;
    const ticket = inspect.ticket;
    setBusy(true);
    setFailure(null);
    const shown = verdict.displayPath ?? verdict.path;
    const run = locate
      ? locateInspectedWorkspace(ticket).then((result) => ({ slug: result.workspace.slug, prefix: result.workspace.prefix, created: false, located: true, files: [], warnings: [] as string[] }))
      : addInspectedWorkspace(ticket, {
          ...(verdict.writes.some((w) => w.role === "gitignore") ? { gitignore: choices.gitignore } : {}),
          ...(verdict.classification === "legacy" ? { migrate: choices.migrate } : {}),
        }).then((result) => ({
          slug: result.workspace.slug,
          prefix: result.workspace.prefix,
          created: result.created,
          located: false,
          files: writtenFiles(verdict, result),
          warnings: [...result.warnings, ...(result.hubError ? [result.hubError] : [])],
        }));
    run.then(
      (outcome) => {
        setBusy(false);
        setDone({ ...outcome, path: shown, folder: verdict.path, global: false });
        setStep("preview");
        browser.reload();
        // The list moved: the switcher, the rail and the Workspaces page behind the dialog follow.
        session.refresh();
      },
      (error: unknown) => {
        setBusy(false);
        const refusal = refusalOf(error);
        setFailure(refusal.message);
        if (refusal.stale) setNonce((n) => n + 1);
      },
    );
  };

  const git = browser.targetEntry?.git ?? false;
  const right = done ? (
    <PreviewRegion announce={`${done.located ? "Located" : done.created ? "Created" : "Added"} ${done.slug}`}>
      <CreatedPane view={done} git={git} home={browser.home} />
    </PreviewRegion>
  ) : (
    <PreviewRegion announce={verdict && !fieldError ? `${words!.eyebrow}. ${words!.lead ?? ""}` : ""}>
      {verdict && !fieldError ? (
        <VerdictPane
          verdict={verdict}
          choices={choices}
          git={git}
          home={browser.home}
          actions={{
            onChoices: setChoices,
            onBrowse: browseTo,
            onNested: () => setHeld({ target, choices, nested: true }),
            onWithoutFolder,
            onCheckAgain: () => setNonce((n) => n + 1),
          }}
        />
      ) : inspect.kind === "checking" ? (
        <CheckingPane slow={inspect.slow} />
      ) : null}
      {failure ? (
        <Notice tone="danger" className="mt-4" data-workspace-failure="">
          {failure}
        </Notice>
      ) : null}
    </PreviewRegion>
  );

  const left = (
    <FolderBrowser
      api={{ ...browser, state: { ...browser.state, listError: browser.state.listError ?? fieldError } }}
      phone={!desk}
      onSubmit={() => {
        if (!desk) {
          if (verdict && !fieldError) setStep("preview");
        } else if (words) act(words.action);
      }}
    />
  );

  if (done) {
    return (
      <Frame
        left={left}
        right={right}
        sentence=""
        sentenceId={sentenceId}
        phoneStep="preview"
        phoneChoose={{ line: null, button: null }}
        onBack={() => {
          setDone(null);
          setStep("choose");
        }}
        start={
          <Button type="button" variant="ghost" className="h-9" data-workspace-done onClick={onClose}>
            Done
          </Button>
        }
        buttons={
          <>
            <Button
              type="button"
              variant="outline"
              className="h-9"
              data-workspace-another
              onClick={() => {
                setDone(null);
                setStep("choose");
              }}
            >
              {locate ? "Locate again" : "Add another"}
            </Button>
            <Button
              type="button"
              className="h-9"
              data-workspace-open={done.slug}
              autoFocus
              ref={(el) => el?.focus()}
              onClick={() => {
                session.setWs(done.slug);
                onClose();
              }}
            >
              Open {done.slug}
            </Button>
          </>
        }
      />
    );
  }

  const checking = !verdict || inspect.kind !== "ready";
  const enabled = !checking && !fieldError && words !== null && words.action.kind !== "none" && (words.action.kind !== "confirm" || inspect.kind === "ready" && inspect.ticket !== null);
  const sentence = fieldError ? fieldError : checking ? "Nothing is written until you choose." : words!.footer;
  const verbLabel = words?.verb ?? (locate ? "Attach here" : "Create workspace");
  const blocked = verdict?.classification === "blocked";

  return (
    <Frame
      left={left}
      right={right}
      sentence={sentence}
      sentenceId={sentenceId}
      phoneStep={step}
      onBack={() => setStep("choose")}
      phoneChoose={{
        line: fieldError ?? (verdict ? phoneVerdictLine(verdict) : inspect.kind === "checking" && inspect.slow ? "Checking…" : " "),
        button: <Verb label="Use this folder" enabled={!checking && !fieldError} onPress={() => setStep("preview")} wide />,
      }}
      buttons={
        <>
          {desk ? <CancelButton onClose={onClose} /> : null}
          {blocked ? (
            <Button type="button" variant="outline" className="h-9" data-check-again onClick={() => setNonce((n) => n + 1)}>
              Check again
            </Button>
          ) : null}
          <Verb label={verbLabel} enabled={enabled} busy={busy} onPress={() => words && act(words.action)} describedBy={sentenceId} verbRef={verbRef} wide={!desk} />
        </>
      }
    />
  );
}

/** "Without a folder": a name, and the workspace Staple keeps in its own folder. */
function GlobalFlow({ onClose, verbRef }: { onClose: () => void; verbRef: React.Ref<HTMLButtonElement> }) {
  const session = useSessionNav();
  const desk = useIsDesk();
  const id = useId();
  const sentenceId = `${id}-sentence`;
  const [name, setName] = useState("");
  const [home, setHome] = useState<string | null>(null);
  const [done, setDone] = useState<CreatedView | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  // Where `~` is on the computer that runs Staple, so the database's path reads as it would there.
  useEffect(() => {
    const controller = new AbortController();
    listHostFolders("~", { signal: controller.signal }).then(
      (listing) => setHome(listing.path),
      () => undefined,
    );
    return () => controller.abort();
  }, []);

  const trimmed = name.trim();
  const ask: WorkspaceInspectAsk | null = useMemo(() => (trimmed && !done ? { intent: "add", global: true, slug: trimmed } : null), [trimmed, done]);
  const inspect = useInspect(ask, nonce);
  const verdict = inspect.kind === "ready" ? inspect.verdict : null;
  const taken = verdict?.classification === "name_taken";
  const nameError = taken ? (verdict!.listed ? `${verdict!.listed.slug} is already on your list.` : verdict!.reason) : inspect.kind === "error" ? inspect.message : null;

  const create = () => {
    if (inspect.kind !== "ready" || !inspect.ticket || !verdict?.workspace) return;
    setBusy(true);
    setFailure(null);
    addInspectedWorkspace(inspect.ticket).then(
      (result) => {
        setBusy(false);
        setDone({
          slug: result.workspace.slug,
          prefix: result.workspace.prefix,
          path: null,
          folder: null,
          global: true,
          created: result.created,
          located: false,
          files: result.created ? [{ path: result.workspace.dbPath, role: "database" }] : [],
          warnings: result.warnings,
        });
        session.refresh();
      },
      (error: unknown) => {
        setBusy(false);
        const refusal = refusalOf(error);
        setFailure(refusal.message);
        if (refusal.stale) setNonce((n) => n + 1);
      },
    );
  };

  const left = (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={`${id}-name`} className="text-label font-medium text-text-secondary">
        Name
      </label>
      <Input
        id={`${id}-name`}
        data-global-name
        autoFocus
        value={name}
        disabled={done !== null}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        placeholder="reading-list"
        aria-invalid={nameError ? true : undefined}
        aria-describedby={`${id}-help`}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) {
            event.preventDefault();
            create();
          }
        }}
      />
      <p id={`${id}-help`} data-global-help className={cn("m-0 text-label", nameError ? "text-[var(--plain-risk-fg)]" : "text-text-tertiary")}>
        {nameError ?? "Lowercase letters, numbers and dashes."}
      </p>
      <p className="m-0 mt-3 max-w-[22rem] text-body text-text-secondary">For work that is not tied to a project folder: errands, reading, a list you share with someone.</p>
    </div>
  );

  const right = done ? (
    <PreviewRegion announce={`Created ${done.slug}`}>
      <CreatedPane view={done} git={false} home={home} />
    </PreviewRegion>
  ) : (
    <PreviewRegion announce={verdict ? verdict.classification : ""}>
      {verdict && verdict.workspace ? (
        <VerdictPane
          verdict={verdict}
          choices={{ gitignore: true, migrate: false, name: "" }}
          git={false}
          home={home}
          actions={{ onChoices: () => undefined, onBrowse: () => undefined, onNested: () => undefined, onWithoutFolder: () => undefined, onCheckAgain: () => setNonce((n) => n + 1) }}
        />
      ) : verdict ? (
        <div className="flex flex-col gap-2">
          <Eyebrow icon="database">New workspace, no folder</Eyebrow>
          <p className="m-0 text-body text-text-secondary">{verdict.reason}</p>
        </div>
      ) : inspect.kind === "checking" ? (
        <CheckingPane slow={inspect.slow} />
      ) : (
        <div className="flex flex-col gap-2">
          <Eyebrow icon="database">New workspace, no folder</Eyebrow>
          <p className="m-0 text-body text-text-tertiary">Type a name to see what Staple will create.</p>
        </div>
      )}
      {failure ? (
        <Notice tone="danger" className="mt-4">
          {failure}
        </Notice>
      ) : null}
    </PreviewRegion>
  );

  if (done) {
    return (
      <Frame
        left={left}
        right={right}
        sentence=""
        sentenceId={sentenceId}
        start={
          <Button type="button" variant="ghost" className="h-9" data-workspace-done onClick={onClose}>
            Done
          </Button>
        }
        buttons={
          <>
            <Button
              type="button"
              variant="outline"
              className="h-9"
              data-workspace-another
              onClick={() => {
                setDone(null);
                setName("");
              }}
            >
              Add another
            </Button>
            <Button
              type="button"
              className="h-9"
              data-workspace-open={done.slug}
              ref={(el) => el?.focus()}
              onClick={() => {
                session.setWs(done.slug);
                onClose();
              }}
            >
              Open {done.slug}
            </Button>
          </>
        }
      />
    );
  }

  const enabled = verdict?.classification === "create" && inspect.kind === "ready" && inspect.ticket !== null;
  return (
    <Frame
      left={left}
      right={right}
      sentence={taken ? "Choose another name to continue." : "Nothing is written until you choose Create workspace."}
      sentenceId={sentenceId}
      buttons={
        <>
          {desk ? <CancelButton onClose={onClose} /> : null}
          <Verb label="Create workspace" enabled={enabled} busy={busy} onPress={create} describedBy={sentenceId} verbRef={verbRef} wide={!desk} />
        </>
      }
    />
  );
}

/** "Find in a folder": search a folder, then choose what to add. */
function FindFlow({ onClose, onAddFolder, verbRef }: { onClose: () => void; onAddFolder: () => void; verbRef: React.Ref<HTMLButtonElement> }) {
  const session = useSessionNav();
  const desk = useIsDesk();
  const sentenceId = useId();
  const browser = useFolderBrowser("~");
  const onAdded = useCallback(() => {
    browser.reload();
    session.refresh();
    // `browser` changes identity per render; its reload does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [browser.reload, session]);
  const discover = useDiscover(onAdded);
  const [step, setStep] = useState<"choose" | "preview">("choose");
  const stage = discover.stage;
  const foot = discoverFooter(stage);
  const root = browser.target;
  const rootOk = root !== null && parseTyped(root).kind === "path" && browser.state.listError === null;
  const locked = stage.stage !== "choose";

  const press = () => {
    switch (foot.kind) {
      case "search":
        if (!rootOk) return;
        discover.start(root!);
        setStep("preview");
        return;
      case "stop":
        discover.stop();
        return;
      case "add":
        discover.add();
        return;
      case "done":
        onClose();
        return;
    }
  };

  const right = <DiscoverPane stage={stage} root={root} home={browser.home} onToggle={discover.toggle} onChange={() => { discover.reset(); setStep("choose"); }} onAddFolder={onAddFolder} />;
  const verb = <Verb label={foot.verb} enabled={foot.enabled && (foot.kind !== "search" || rootOk)} busy={stage.stage === "results" && stage.adding} onPress={press} describedBy={sentenceId} verbRef={verbRef} wide={!desk} />;
  return (
    <Frame
      left={<FolderBrowser api={browser} locked={locked} phone={!desk} onSubmit={press} />}
      right={right}
      sentence={foot.footer}
      sentenceId={sentenceId}
      phoneStep={stage.stage === "choose" ? "choose" : step}
      onBack={() => {
        discover.reset();
        setStep("choose");
      }}
      phoneChoose={{ line: root ? `Search ${root}` : " ", button: verb }}
      buttons={
        <>
          {desk && foot.kind !== "done" && foot.kind !== "stop" ? <CancelButton onClose={onClose} /> : null}
          {verb}
        </>
      }
    />
  );
}

/** "From a link": the pasted link goes to the join dialog, which previews before it sends anything. */
function ShareLinkForm({ onDone }: { onDone: () => void }) {
  const id = useId();
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <form
      data-workspace-link-form
      className="flex max-w-[30rem] flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (shareLinkOf(text) === null) {
          setProblem("This is not a share link. A share link ends in /join/ and a code.");
          return;
        }
        const link = text.trim();
        onDone();
        // After this dialog's own history entry has gone, so the join dialog's is not popped with it.
        whenHistoryIsFree(() => openJoinLink(link));
      }}
    >
      <p className="m-0 mb-2 text-body text-text-secondary">Paste the share link a teammate sent you. Staple shows what it would join before anything is sent.</p>
      <label htmlFor={id} className="text-label font-medium text-text-secondary">
        Share link
      </label>
      <Input
        id={id}
        autoFocus
        value={text}
        placeholder="https://…/join/…"
        aria-invalid={problem !== null}
        aria-describedby={problem ? `${id}-problem` : undefined}
        className="font-mono"
        onChange={(event) => {
          setText(event.target.value);
          setProblem(null);
        }}
      />
      {problem ? (
        <p id={`${id}-problem`} className="m-0 text-label text-[var(--plain-risk-fg)]">
          {problem}
        </p>
      ) : null}
      <div className="mt-2 flex justify-end gap-2 max-md:flex-col-reverse max-md:[&>button]:w-full">
        <Button type="button" variant="ghost" className="h-9" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" className="h-9" disabled={text.trim() === ""}>
          Continue
        </Button>
      </div>
    </form>
  );
}

export function WorkspaceDialog({ request, onOpenChange }: { request: WorkspaceDialogRequest; onOpenChange: (open: boolean) => void }) {
  const desk = useIsDesk();
  const focusBack = useFocusBack();
  const locate = request.mode === "locate" ? request.slug : null;
  const [tab, setTab] = useState<Tab>(request.mode === "locate" ? "folder" : request.mode);
  const verbRef = useRef<HTMLButtonElement>(null);
  const { title, description } = workspaceDialogTitle(request);
  const close = () => onOpenChange(false);

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        data-workspace-dialog={locate ? "locate" : tab}
        className={cn("flex flex-col gap-0 overflow-hidden p-0 md:h-[min(40rem,calc(100dvh-2rem))] sm:max-w-[57.5rem]", PHONE_SHEET_CLASS, "max-md:overflow-hidden max-md:pb-[env(safe-area-inset-bottom)]")}
        onCloseAutoFocus={focusBack}
        onKeyDown={(event) => {
          // Ctrl or Cmd+Enter presses the verb.
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            verbRef.current?.click();
          }
        }}
      >
        <header className="flex shrink-0 items-center gap-4 border-b py-3 pr-14 pl-6 max-md:flex-col max-md:items-stretch max-md:gap-3 max-md:px-4 max-md:pt-0 md:min-h-14">
          <div className="flex min-w-0 items-baseline gap-3 max-md:min-h-11 max-md:items-center">
            <DialogTitle className="text-[18px] font-semibold whitespace-nowrap">{title}</DialogTitle>
            {locate ? <DialogDescription className="truncate text-label text-text-tertiary max-md:hidden">{description}</DialogDescription> : <DialogDescription className="sr-only">{description}</DialogDescription>}
          </div>
          {locate ? null : (
            <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)}>
              <TabsList aria-label="Ways to add a workspace" className="max-md:w-full pointer-coarse:h-10">
                {WORKSPACE_TABS.map((item) => (
                  <TabsTrigger key={item.key} value={item.key} data-workspace-tab={item.key} className="pointer-coarse:h-[34px] pointer-coarse:min-h-0">
                    {desk ? item.label : item.short}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          )}
        </header>
        {tab === "link" && !locate ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 py-5 max-md:px-4">
            <ShareLinkForm onDone={close} />
          </div>
        ) : tab === "global" && !locate ? (
          <GlobalFlow key="global" onClose={close} verbRef={verbRef} />
        ) : tab === "find" && !locate ? (
          <FindFlow key="find" onClose={close} onAddFolder={() => setTab("folder")} verbRef={verbRef} />
        ) : (
          <FolderFlow key={locate ?? "folder"} locate={locate} onClose={close} onWithoutFolder={() => setTab("global")} verbRef={verbRef} />
        )}
      </DialogContent>
    </Dialog>
  );
}
