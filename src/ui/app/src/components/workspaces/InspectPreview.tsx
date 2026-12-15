/**
 * The right pane of Add workspace and Locate: what Staple will do about the targeted folder,
 * read from disk without writing (`POST /api/hub/workspaces/inspect`) and on screen before the
 * verb can be pressed. One verdict per target; a new target never shows the previous verdict.
 *
 * Top to bottom: an eyebrow naming the verdict, the target path, the identity block, what
 * Staple will do as a bordered list (a mark per line: will create, already so, untouched), then
 * Details. After adding, the same pane is the confirmation ({@link CreatedPane}).
 *
 * {@link useInspect} asks for the verdict 150ms after the target settles and says "Checking…"
 * only when the answer takes longer than 200ms.
 */
import { useEffect, useId, useState, type ComponentType, type ReactNode } from "react";
import {
  Ban,
  Check,
  CircleCheck,
  Database,
  FolderCheck,
  FolderPlus,
  FolderTree,
  GitBranch,
  History,
  Info,
  LoaderCircle,
  MapPin,
  Minus,
  Plus,
  TriangleAlert,
} from "lucide-react";
import { CommandLine } from "@/components/plain/States";
import { Details, Notice, StateChip, Switch } from "@/settings/page/blocks";
import { Input } from "@/components/ui/input";
import { ApiError, inspectWorkspace, type WorkspaceInspectAsk } from "@/lib/api";
import type { WorkspaceConsentTicket, WorkspaceVerdict } from "@/lib/types";
import { cn } from "@/lib/utils";
import { folderOfDatabase, GITIGNORE_OFF, numberingLine, prefixLine, statsLine, verdictWords, writeLabel, WRITE_CAPTIONS, type VerdictIcon } from "@/lib/workspace-text";

const ICONS: Record<VerdictIcon, ComponentType<{ className?: string; "aria-hidden"?: boolean }>> = {
  "folder-plus": FolderPlus,
  "folder-check": FolderCheck,
  history: History,
  "git-branch": GitBranch,
  "folder-tree": FolderTree,
  ban: Ban,
  "triangle-alert": TriangleAlert,
  "map-pin": MapPin,
  database: Database,
  "circle-check": CircleCheck,
  loader: LoaderCircle,
};

export type InspectState =
  | { kind: "idle" }
  | { kind: "checking"; key: string; slow: boolean }
  | { kind: "ready"; key: string; verdict: WorkspaceVerdict; ticket: WorkspaceConsentTicket | null }
  | { kind: "error"; key: string; message: string };

/** The verdict for `ask` (null asks nothing), re-asked when `nonce` moves ("Check again"). */
export function useInspect(ask: WorkspaceInspectAsk | null, nonce = 0): InspectState {
  const key = ask ? `${JSON.stringify(ask)}#${nonce}` : null;
  const [state, setState] = useState<InspectState>({ kind: "idle" });
  useEffect(() => {
    if (!key || !ask) {
      setState({ kind: "idle" });
      return;
    }
    const controller = new AbortController();
    setState({ kind: "checking", key, slow: false });
    const slow = window.setTimeout(() => setState((s) => (s.kind === "checking" && s.key === key ? { ...s, slow: true } : s)), 350);
    const start = window.setTimeout(() => {
      inspectWorkspace(ask, { signal: controller.signal }).then(
        ({ verdict, ticket }) => {
          if (!controller.signal.aborted) setState({ kind: "ready", key, verdict, ticket });
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          setState({ kind: "error", key, message: error instanceof ApiError || error instanceof Error ? error.message : String(error) });
        },
      );
    }, 150);
    return () => {
      controller.abort();
      window.clearTimeout(slow);
      window.clearTimeout(start);
    };
    // `key` carries the ask.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  // The render that names a new target, before the effect has run: never the old verdict.
  if (key === null) return { kind: "idle" };
  if (state.kind === "idle" || state.key !== key) return { kind: "checking", key, slow: false };
  return state;
}

/** The choices the pane offers that change what the add does. */
export interface PreviewChoices {
  gitignore: boolean;
  migrate: boolean;
  /** The name as typed in Details; "" for the one Staple chose. */
  name: string;
}

export interface PreviewActions {
  onChoices: (next: Partial<PreviewChoices>) => void;
  /** Point the browser at another folder (the repository root, the main checkout). */
  onBrowse: (path: string) => void;
  /** "Make this folder its own workspace". */
  onNested: () => void;
  /** "Create a workspace without a folder". */
  onWithoutFolder: () => void;
  onCheckAgain: () => void;
}

export function WorkspaceTile({ name, size = "lg", dashed = false }: { name: string; size?: "lg" | "sm"; dashed?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center font-semibold leading-none",
        size === "lg" ? "size-10 rounded-lg text-[17px]" : "size-6 rounded-md text-[11px]",
        dashed ? "border border-dashed border-border-strong text-text-tertiary" : "bg-foreground text-background",
      )}
    >
      {(name || "?").slice(0, 1).toUpperCase()}
    </span>
  );
}

export function Eyebrow({ icon, children, tone = "tertiary" }: { icon: VerdictIcon; children: ReactNode; tone?: "tertiary" | "ok" }) {
  const Icon = ICONS[icon];
  return (
    <p data-preview-eyebrow className={cn("m-0 flex items-center gap-1.5 text-label", tone === "ok" ? "text-[var(--plain-ok-fg)]" : "text-text-tertiary")}>
      <Icon aria-hidden className={cn("size-3.5", icon === "loader" && "animate-spin motion-reduce:animate-none")} />
      {children}
    </p>
  );
}

export function PathLine({ path, git }: { path: string; git: boolean }) {
  return (
    <p className="m-0 flex min-w-0 items-center gap-2">
      <span title={path} className="min-w-0 truncate font-mono text-label text-text-secondary">
        {path}
      </span>
      {git ? (
        <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded border px-1.5 text-caption text-text-secondary">
          <GitBranch aria-hidden className="size-3" />
          Git
        </span>
      ) : null}
    </p>
  );
}

export function Identity({ name, prefix, line, chip }: { name: string; prefix: string; line: string | null; chip?: ReactNode }) {
  return (
    <div data-preview-identity className="flex items-center gap-3">
      <WorkspaceTile name={prefix || name} />
      <div className="min-w-0 flex-1">
        <p className="m-0 flex items-baseline gap-2">
          <span className="truncate text-[15px] font-semibold text-foreground">{name}</span>
          <span className="shrink-0 font-mono text-caption text-text-tertiary">{prefix}</span>
        </p>
        {line ? <p className="m-0 text-label text-text-tertiary">{line}</p> : null}
      </div>
      {chip}
    </div>
  );
}

type Mark = "plus" | "check" | "minus";

export function PlanList({ title, hint, lines }: { title: string; hint?: string; lines: ReadonlyArray<{ mark: Mark; main: ReactNode; caption?: ReactNode; end?: ReactNode; warn?: boolean; key: string }> }) {
  const MARK = { plus: Plus, check: Check, minus: Minus } as const;
  return (
    <div data-preview-plan className="flex flex-col gap-2">
      <p className="m-0 text-body font-medium text-foreground">
        {title}
        {hint ? <span className="ml-2 text-label font-normal text-text-tertiary">{hint}</span> : null}
      </p>
      <ul className="m-0 flex list-none flex-col divide-y rounded-lg border p-0">
        {lines.map((line) => {
          const Icon = MARK[line.mark];
          return (
            <li key={line.key} data-plan-line={line.key} className="flex min-h-10 items-center gap-3 px-3 py-2">
              <Icon aria-hidden className={cn("size-3.5 shrink-0", line.mark === "check" ? "text-[var(--plain-ok-fg)]" : "text-text-tertiary")} />
              <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                <span className="min-w-0 break-all font-mono text-label text-foreground">{line.main}</span>
                {line.caption ? <span className={cn("text-label", line.warn ? "text-[var(--plain-tight-fg)]" : "text-text-tertiary")}>{line.caption}</span> : null}
              </span>
              {line.end}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** A plain-words line in the plan (not a file name). */
function Words({ children }: { children: ReactNode }) {
  return <span className="font-sans">{children}</span>;
}

const ALSO_REFUSED: Record<string, { path: string; caption: string }> = {
  root: { path: "/", caption: "The whole disk" },
  home: { path: "~", caption: "Your home folder" },
  staple_home: { path: "~/.staple", caption: "Staple's own data" },
};

/** The verdict, drawn. */
export function VerdictPane({
  verdict,
  choices,
  actions,
  git,
  home,
}: {
  verdict: WorkspaceVerdict;
  choices: PreviewChoices;
  actions: PreviewActions;
  /** The target is a Git checkout (the browser's badge). */
  git: boolean;
  /** The home folder's real path, to write paths under it with `~`. */
  home: string | null;
}) {
  const id = useId();
  const words = verdictWords(verdict, { migrate: choices.migrate });
  const ws = verdict.workspace;
  const c = verdict.classification;
  const folder = verdict.path;
  const shown = verdict.displayPath ?? verdict.path;
  const global = ws?.layout === "global" || (verdict.path === null && verdict.intent === "add");
  const creating = c === "create" || c === "git_subdir" || c === "name_taken" || (c === "absent_match" && verdict.writes.some((w) => w.role === "database"));
  const locate = verdict.intent === "locate";

  const writesList = verdict.writes.map((write) => {
    const off = write.role === "gitignore" && !choices.gitignore;
    return {
      key: write.role,
      mark: "plus" as Mark,
      main: writeLabel(write.path, folder, home ?? undefined),
      caption: off ? GITIGNORE_OFF : WRITE_CAPTIONS[write.role],
      warn: off,
      end: write.optional ? (
        <Switch checked={choices.gitignore} onCheckedChange={(gitignore) => actions.onChoices({ gitignore })} label={`Write ${writeLabel(write.path, folder)}`} data-gitignore-switch="" />
      ) : undefined,
    };
  });

  const untouched = (what: string) => ({ key: "untouched", mark: "minus" as Mark, main: <Words>{what}</Words>, caption: "Untouched" });
  /** What adding an existing workspace writes beside its database: the companions it lacks, or nothing. */
  const companions = writesList.length > 0 ? writesList : [untouched("Files in this folder")];

  let body: ReactNode = null;
  if (global && (c === "create" || c === "name_taken") && ws) {
    body = (
      <>
        <PlanList
          title="Staple will create"
          hint="in its own folder"
          lines={[
            { key: "database", mark: "plus", main: writeLabel(ws.dbPath, null, home ?? undefined), caption: WRITE_CAPTIONS.database },
            { key: "guide", mark: "minus", main: <Words>AGENTS.md and .gitignore</Words>, caption: "Not written. There is no project folder to put them in." },
          ]}
        />
        <div className="flex flex-col gap-1.5">
          <p className="m-0 text-label text-text-secondary">Agents reach it by name:</p>
          <CommandLine text={`staple --ws ${ws.slug} next`} />
        </div>
      </>
    );
  } else if (creating) {
    body = (
      <>
        <PlanList title="Staple will create" hint="in this folder" lines={writesList} />
        <p className="m-0 text-label text-text-tertiary">Nothing else in this folder is changed.</p>
      </>
    );
  } else if (c === "register" && ws) {
    body = <PlanList title="Staple will" lines={[{ key: "add", mark: "plus", main: <Words>Add {ws.slug} to your list</Words>, caption: "It opens where it is" }, ...companions]} />;
  } else if (c === "legacy" && ws) {
    const from = writeLabel(verdict.migration?.from ?? ws.dbPath, folder);
    const to = writeLabel(verdict.migration?.to ?? "", folder);
    // Moved, the companions land beside the new database instead.
    const fromDir = (verdict.migration?.from ?? "").replace(/\/[^/]*$/, "");
    const toDir = (verdict.migration?.to ?? "").replace(/\/[^/]*$/, "");
    const movedCompanions = writesList.map((line, index) => ({ ...line, main: writeLabel(verdict.writes[index]!.path.replace(fromDir, toDir), folder) }));
    body = (
      <>
        <PlanList
          title="Staple will"
          lines={
            choices.migrate
              ? [
                  { key: "add", mark: "plus", main: <Words>Add {ws.slug} to your list</Words> },
                  { key: "move", mark: "plus", main: to, caption: `Moved from ${from}, with a backup copy of the old one kept` },
                  ...movedCompanions,
                ]
              : [{ key: "add", mark: "plus", main: <Words>Add {ws.slug} to your list</Words>, caption: "It opens where it is" }, ...writesList, { key: "kept", mark: "minus", main: from, caption: "Untouched" }]
          }
        />
        <label className="flex cursor-pointer items-start gap-2.5">
          <input
            type="checkbox"
            data-migrate-checkbox
            checked={choices.migrate}
            onChange={(event) => actions.onChoices({ migrate: event.target.checked })}
            aria-describedby={`${id}-migrate-help`}
            className="mt-0.5 size-4 shrink-0 accent-[var(--primary)]"
          />
          <span className="flex flex-col gap-0.5">
            <span className="text-body text-foreground">
              Move it to <code className="font-mono">{to || ".staple/staple.db"}</code>
            </span>
            <span id={`${id}-migrate-help`} className="text-label text-text-tertiary">
              Moves the database to the new place and keeps a backup copy of the old one. You can also do this later.
            </span>
          </span>
        </label>
      </>
    );
  } else if (c === "resume") {
    body = (
      <PlanList
        title="Staple will"
        lines={[
          { key: "finish", mark: "plus", main: <Words>Finish the move to {writeLabel(verdict.migration?.to ?? "", folder) || ".staple/staple.db"}</Words> },
          { key: "kept", mark: "minus", main: writeLabel(verdict.migration?.from ?? "", folder) || ".tasks/tasks.db", caption: "Its backup is kept" },
        ]}
      />
    );
  } else if (c === "moved" && ws) {
    const was = verdict.listed?.path ? writeLabel(folderOfDatabase(verdict.listed.path), null, home ?? undefined) : null;
    body = <PlanList title="Staple will" lines={[{ key: "move", mark: "plus", main: <Words>Update {ws.slug}'s location on your list</Words>, caption: was ? `Was at ${was}` : undefined }, ...(locate ? [untouched("Files in this folder")] : companions)]} />;
  } else if (c === "absent_match" && ws) {
    body = <PlanList title="Staple will" lines={[{ key: "attach", mark: "plus", main: <Words>Attach this folder to {ws.slug}</Words>, caption: "Same name, prefix and sync identity" }, ...(locate ? [untouched("Files in this folder")] : companions)]} />;
  } else if (c === "blocked") {
    const two = /\.staple\/staple\.db/.test(verdict.reason) && /\.tasks\/tasks\.db/.test(verdict.reason);
    const command = verdict.repair ? (verdict.repair.command.startsWith("staple doctor --dir ") && shown ? `staple doctor --dir ${shown}` : verdict.repair.command) : null;
    body = (
      <>
        <Notice tone="danger" icon={TriangleAlert} data-blocked-notice="">
          {two ? (
            <>
              <span className="font-medium">Two task databases are here.</span> Staple will not choose one for you, because picking by date could drop work.
            </>
          ) : (
            verdict.reason
          )}
        </Notice>
        {two ? (
          <ul className="m-0 flex list-none flex-col divide-y rounded-lg border p-0">
            {[".staple/staple.db", ".tasks/tasks.db"].map((file) => (
              <li key={file} className="flex min-h-10 items-center gap-3 px-3 py-2">
                <Database aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />
                <span className="font-mono text-label text-foreground">{file}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {command ? (
          <div className="flex flex-col gap-1.5">
            <p className="m-0 text-label text-text-secondary">{two ? "A terminal can tell them apart:" : "A terminal can tell what is wrong:"}</p>
            <CommandLine text={command} />
          </div>
        ) : null}
        {two ? (
          <Details summary="What Staple found">
            <p className="m-0 text-label break-words text-text-tertiary">{verdict.reason}</p>
          </Details>
        ) : null}
      </>
    );
  } else if (c === "unsafe") {
    const others = Object.entries(ALSO_REFUSED).filter(([kind]) => kind !== verdict.unsafe?.kind);
    body = (
      <>
        <PlanList title="Also refused" lines={others.map(([kind, item]) => ({ key: kind, mark: "minus" as Mark, main: item.path, caption: item.caption }))} />
        <button type="button" data-without-folder onClick={actions.onWithoutFolder} className="self-start text-label text-foreground underline underline-offset-2 focus-ring">
          Create a workspace without a folder
        </button>
      </>
    );
  }

  const owner = verdict.redirect?.workspace ?? null;
  const ownerCard =
    (c === "worktree" || c === "inside_workspace") && (owner || verdict.redirect?.path) ? (
      <div data-preview-owner className="flex items-center gap-3 rounded-lg border px-3 py-2.5">
        <WorkspaceTile name={owner?.prefix ?? ""} size="sm" />
        <div className="min-w-0 flex-1">
          <p className="m-0 flex items-baseline gap-2">
            <span className="truncate text-body font-medium text-foreground">{owner?.slug ?? "No workspace yet"}</span>
            {owner ? <span className="font-mono text-caption text-text-tertiary">{owner.prefix}</span> : null}
          </p>
          {verdict.redirect?.path ? (
            <p title={verdict.redirect.path} className="m-0 truncate font-mono text-caption text-text-tertiary">
              {writeLabel(verdict.redirect.path, null, home ?? undefined)}
            </p>
          ) : null}
        </div>
        {owner && verdict.listed ? <StateChip tone="ok">On your list</StateChip> : null}
      </div>
    ) : null;

  const identityLine = creating ? (ws ? numberingLine(ws.prefix) : null) : statsLine(verdict.stats);
  const chip =
    locate && c === "absent_match" ? <StateChip tone="ok">Identity matches</StateChip> : locate && c === "moved" ? <StateChip tone="ok">Same name and prefix</StateChip> : undefined;
  const showIdentity = ws !== null && c !== "worktree" && c !== "inside_workspace";
  const details = creating && !global && ws;

  return (
    <div data-verdict={c} className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Eyebrow icon={words.icon}>{words.eyebrow}</Eyebrow>
        {shown ? <PathLine path={c === "unsafe" && verdict.path && verdict.path !== shown ? `${shown} (${verdict.path})` : shown} git={git} /> : null}
      </div>
      {c === "git_subdir" ? (
        <Notice
          icon={Info}
          action={
            verdict.redirect?.path ? (
              <button type="button" data-repository-root onClick={() => actions.onBrowse(verdict.redirect!.path!)} className="rounded-md border bg-card px-2 py-1 text-label text-foreground hover:bg-surface-hover focus-ring">
                Use the repository root instead
              </button>
            ) : undefined
          }
        >
          {words.lead}
        </Notice>
      ) : null}
      {c === "legacy" ? (
        <Notice icon={Info}>This workspace keeps its tasks in .tasks/tasks.db, the layout Staple used before .staple. It works as it is.</Notice>
      ) : null}
      {words.lead && c !== "git_subdir" && c !== "blocked" && c !== "name_taken" && c !== "moved" ? (
        <div className="flex flex-col gap-1">
          <p data-preview-lead className="m-0 text-body font-medium text-foreground">
            {words.lead}
          </p>
          {words.sub ? <p className="m-0 text-label text-text-secondary">{words.sub}</p> : null}
        </div>
      ) : null}
      {ownerCard}
      {c === "inside_workspace" ? (
        <button type="button" data-nested onClick={actions.onNested} className="self-start text-label text-foreground underline underline-offset-2 focus-ring">
          Make this folder its own workspace
        </button>
      ) : null}
      {showIdentity && ws ? <Identity name={ws.slug} prefix={ws.prefix} line={identityLine} chip={chip} /> : null}
      {body}
      {details ? (
        <Details summary="Details" defaultOpen={c === "name_taken" || choices.name !== ""} className="[&>div]:flex [&>div]:flex-col [&>div]:gap-3">
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-name`} className="text-label font-medium text-text-secondary">
              Name
            </label>
            <Input
              id={`${id}-name`}
              data-preview-name
              value={choices.name === "" ? ws.slug : choices.name}
              aria-invalid={c === "name_taken" || undefined}
              aria-describedby={`${id}-name-help`}
              autoCapitalize="off"
              spellCheck={false}
              onChange={(event) => actions.onChoices({ name: event.target.value })}
            />
            <p id={`${id}-name-help`} className={cn("m-0 text-label", c === "name_taken" ? "text-[var(--plain-risk-fg)]" : "text-text-tertiary")}>
              {c === "name_taken" ? `${verdict.listed?.slug ?? ws.slug} is already on your list. Choose another name.` : "Lowercase letters, numbers and dashes"}
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <p className="m-0 text-label font-medium text-text-secondary">Task prefix</p>
            <p className="m-0 text-label text-text-tertiary">
              <span className="font-mono text-foreground">{ws.prefix}</span> · chosen for you · {prefixLine(verdict.prefix)}
            </p>
          </div>
        </Details>
      ) : null}
    </div>
  );
}

/** The pane while there is no verdict for the target yet. */
export function CheckingPane({ slow }: { slow: boolean }) {
  return <div data-verdict="checking">{slow ? <Eyebrow icon="loader">Checking…</Eyebrow> : null}</div>;
}

/** What was added, and the proof: the pane after the verb. */
export interface CreatedView {
  slug: string;
  prefix: string;
  /** The folder as shown, and as it resolved (to write the files relative to it). */
  path: string | null;
  folder: string | null;
  global: boolean;
  /** Whether a new database was made (Created) or an existing one put on the list (Added). */
  created: boolean;
  located: boolean;
  files: Array<{ path: string; role: "database" | "guide" | "gitignore" | "manifest" }>;
  warnings: string[];
}

export function CreatedPane({ view, git, home }: { view: CreatedView; git: boolean; home: string | null }) {
  const eyebrow = view.located ? "Located" : view.created ? "Created" : "Added to your list";
  return (
    <div data-verdict="created" className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Eyebrow icon="circle-check" tone="ok">
          {eyebrow}
        </Eyebrow>
        {view.path ? <PathLine path={view.path} git={git} /> : null}
      </div>
      <Identity name={view.slug} prefix={view.prefix} line={view.created ? numberingLine(view.prefix) : null} />
      {view.files.length > 0 ? (
        <PlanList
          title="Staple created"
          lines={view.files.map((file) => ({ key: file.role, mark: "check" as Mark, main: writeLabel(file.path, view.folder, home ?? undefined), caption: WRITE_CAPTIONS[file.role] }))}
        />
      ) : null}
      <p data-created-sentence className="m-0 text-body text-text-secondary">
        {view.located
          ? `${view.slug} is on your list here. Its tasks open from this folder now.`
          : view.global
            ? `${view.slug} is on your list. Agents reach it by name.`
            : `${view.slug} is on your list. Coding agents that work in this folder find it by themselves.`}
      </p>
      {view.global ? <CommandLine text={`staple --ws ${view.slug} next`} /> : null}
      {view.warnings.map((warning) => (
        <Notice key={warning} tone="warn" icon={TriangleAlert}>
          {warning}
        </Notice>
      ))}
    </div>
  );
}

/** The preview pane's frame: a labelled live region whose content crossfades per target. */
export function PreviewRegion({ children, announce, fadeKey }: { children: ReactNode; announce: string; fadeKey?: string }) {
  return (
    <section aria-label="What Staple will do" data-preview-pane className="flex min-h-0 flex-1 flex-col">
      <p aria-live="polite" className="sr-only">
        {announce}
      </p>
      <div key={fadeKey ?? announce} className="min-h-0 flex-1 animate-in fade-in-0 duration-(--motion-duration-fast) motion-reduce:animate-none">
        {children}
      </div>
    </section>
  );
}
