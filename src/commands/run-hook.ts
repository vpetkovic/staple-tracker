/**
 * `staple run hook` — interactive adapters for autopilot runs (`src/core/run-hook.ts`,
 * design/runs.md "Interactive sessions: stop hooks").
 *
 *   run hook <provider>-stop [--max-repeats N] [--max-blocks N]   (the hook itself; stdin: the payload)
 *   run hook bind [--run <id>] [--session <id>] [--provider P]
 *   run hook unbind [--session <id>] [--provider P] | --run <id>
 *   run hook install <provider> [--user | --project | --local] [--print] [--staple <cmd>] [--dir <project>]
 *
 * The hook verb is called by the agent CLI, not by a person or an agent, so it follows the
 * provider's contract rather than staple's: it always exits 0, its stdout is the
 * provider's answer, and a failure of any kind lets the session stop with a message rather
 * than reaching cli.ts's catch (whose validation exit 2 is a BLOCK to Claude Code).
 *
 * No MCP twin, like `run drive`: the hook is run by the provider, and `bind` reads the
 * session id the provider exports to its tool shells (or the directory it runs in), which
 * an MCP server spawned once per session does not see change on `/clear`.
 */
import { spawn } from "node:child_process";
import { readConfig } from "../config/file.js";
import { randomBytes } from "node:crypto";
import { forgetInstall, installation, managedEntry, rememberInstall } from "../core/hook-installation.js";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { isatty } from "node:tty";
import { parseArgs } from "node:util";
import { readStdinToEnd } from "../onboarding/prompts.js";
import { writeFileAtomic } from "../config/atomic.js";
import { stapleHome } from "../config/home.js";
import { openWorkspace } from "../core/open.js";
import {
  DEFAULT_MAX_BLOCKS,
  DEFAULT_MAX_REPEATS,
  PENDING_BINDING_TTL_SECONDS,
  type HookVerdict,
  bindPending,
  bindSession,
  bindingPath,
  stopHook,
  unbindPending,
  unbindRun,
  unbindSession,
} from "../core/run-hook.js";
import {
  ASSIST_PROVIDERS,
  HOOK_INSTALL_SCOPES,
  HOOK_PROVIDERS,
  type HookInstallScope,
  type HookProvider,
  hookStanza,
  mergeHook,
  providerByCommand,
  sessionFromEnv,
} from "../core/run-hook-providers.js";
import { assistStop, pairHook, recordStop } from "../core/hook-pairing.js";
import { clearHookHealth, hookOverview, recordDelivery, recordProbe, type HookFailure } from "../core/hook-health.js";
import { recordAgentTurn } from "../core/telemetry/agent-turns.js";
import { sessionRefOf } from "../core/telemetry/formats.js";
import { shellQuote } from "../core/run-driver.js";
import { scopeLabel } from "../core/run-store.js";
import { editTarget } from "../core/telemetry/collection/statusline.js";
import { resolveWorkspace } from "../core/workspace.js";
import { StapleError, nowIso } from "../core/types.js";
import { positiveInteger } from "./run.js";

const PROVIDER_NAMES = Object.keys(HOOK_PROVIDERS);
const ASSIST_NAMES = ASSIST_PROVIDERS.map((provider) => provider.name);
const HOOK_VERBS = Object.values(HOOK_PROVIDERS).map((provider) => provider.command);

export const HOOK_HELP = `staple run hook — keep a session you are in working an autopilot run.

A stop hook runs whenever the agent is about to end its turn. For a session
bound to a live run it asks the tracker: the current ticket is still yours and
unfinished, or was handed on without a "review: ..." comment -> keep going and
finish it; run continue says take -> keep going with the next ticket (already
checked out); wait or stop -> the session may stop, and the reason is shown
where the CLI can show it. Unbound sessions, sessions run drive started, and
runs a driver is attached to are never touched.

Providers (a documented hook that can keep a turn going):
${Object.values(HOOK_PROVIDERS)
  .map((provider) => `  ${provider.name.padEnd(8)} ${provider.label}, ${provider.event} hook: staple run hook ${provider.command}`)
  .join("\n")}

  run hook status [provider] [--user | --project | --local] [--check]
              show configuration and provider delivery. --check tests the adapter offline.
  run hook clear <provider>   clear delivery timestamps and errors, keeping session choices and pairings
  run hook pair <ticket> [--provider ${ASSIST_NAMES.join("|")}]
              [--session ID | --code CODE] [--remind]
              link a session to your current attempt for 24 hours by hand. A session
              that checked the ticket out connects on its next stop without this. Use
              it for a session Staple could not identify, or with --remind to be
              prompted for a missing checkpoint on stop (off otherwise)
  run hook unpair [--provider ${ASSIST_NAMES.join("|")}] [--session ID | --code CODE]
              end the pairing and its reminders without changing history or run ownership
  run hook remove <provider> --user|--project|--local [--yes]
              preview removal of a managed entry. --yes applies it with a backup.
  run hook install <provider> [--observe | --assist] [--print] [--user | --project | --local]
              print the settings stanza that installs the hook (the default),
              or add it to the user's, the project's or (claude) the project's
              local settings file, every other setting kept (a backup goes to
              <staple home>/backups/hooks/). --print with a scope prints the
              managed stanza only for --observe or --assist, otherwise the merged file.
              Installing twice changes nothing.
              --observe records delivery only. --assist (${ASSIST_NAMES.join(", ")})
              also connects a session to the ticket it checked out, and works the
              run a session was bound to with run hook bind.
              --staple CMD: the staple command the hook runs (default: staple)
              --dir DIR: the project for --project/--local (default: here)
  run hook bind [--run <run-id>] [--session <id>] [--provider <provider>]
              bind this session to a live run (default: your one live run;
              provider: claude). The session is --session, else the variable the
              CLI exports (${Object.values(HOOK_PROVIDERS)
                .filter((provider) => provider.sessionEnv !== null)
                .map((provider) => `$${provider.sessionEnv}`)
                .join(",\n              ")}). A CLI that
              exports none gets a PENDING binding: its next stop in this
              directory (or below it) within ${PENDING_BINDING_TTL_SECONDS / 60} minutes claims it. Then end
              your turn: the hook hands the session the run's tickets one by
              one. One run, one session: refused (conflict) for a run another
              session is bound to (unbind --run first), an ended run, or one
              run drive is working
  run hook unbind [--session <id>] [--provider <provider>] | --run <run-id>
              stop the hook acting for this session (without a session: the
              pending binding made here), or, with --run, for every session
              bound to that run; the run is unchanged
  run hook <provider>-stop [--max-repeats N] [--max-blocks N]
              the hook itself: reads the provider's payload on stdin, answers in
              the provider's format, always exits 0. The same reminder is given
              at most N times in a row (${DEFAULT_MAX_REPEATS}), and at most N continuations in
              a row per prompt (${DEFAULT_MAX_BLOCKS}); past either the session may stop

A person ends the whole thing at any time with "staple run stop" (or the UI's
Stop): the next stop hook then lets the session stop and says why.

  --actor A        who acts (bind without --run); else $STAPLE_AGENT, else $USER
  --json           machine-readable output for setup, status and session commands`;

export function runHookCommand(rest: string[]): void {
  const verb = rest[0];
  // Help first: a person typing `run hook claude-stop --help` wants the page, not a hook answer.
  if (rest.includes("--help") || rest.includes("-h")) return console.log(HOOK_HELP);
  if (verb !== undefined && providerByCommand(verb) !== null) return runStopHook(providerByCommand(verb)!, rest.slice(1));
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      db: { type: "string" },
      ws: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      actor: { type: "string" },
      run: { type: "string" },
      session: { type: "string" },
      provider: { type: "string" },
      remind: { type: "boolean" },
      code: { type: "string" },
      observe: { type: "boolean" },
      assist: { type: "boolean" },
      yes: { type: "boolean" },
      check: { type: "boolean" },
      print: { type: "boolean" },
      user: { type: "boolean" },
      project: { type: "boolean" },
      local: { type: "boolean" },
      staple: { type: "string" },
      dir: { type: "string" },
    },
  });
  const [sub, target] = positionals;
  if (values.help === true || sub === undefined || sub === "help") return console.log(HOOK_HELP);
  if (sub === "status") {
    const scopes = HOOK_INSTALL_SCOPES.filter((scope) => values[scope]);
    if (scopes.length > 1) throw new StapleError("validation", "Select one scope.");
    const providers = hookOverview(resolve(values.dir ?? process.cwd()), scopes[0], values.check, target ? providerNamed(target) : undefined);
    if (values.json) return console.log(JSON.stringify({ providers }));
    for (const row of providers) {
      console.log(`${row.label} (${row.scope}, ${row.event}) — ${row.state}. Trust unknown. Pairing ${row.pairing ? "supported" : "unavailable"}.`);
      for (const session of row.sessions)
        console.log(`  …${session.code}  ${session.seen}  ${session.paired ? "paired" : session.connected ? "connected" : "no ticket"}${session.reminders ? " · reminders on" : ""}`);
      console.log(
        `  Last ${row.deliveryScope} delivery ${row.lastDelivery ?? "never"}. Last error ${row.lastError ?? "none"}.${row.check ? " Offline check " + row.check + "." : ""} ${row.next}`,
      );
    }
    return;
  }
  if (sub === "clear") {
    const provider = providerNamed(target ?? "");
    clearHookHealth(provider);
    return console.log(values.json ? JSON.stringify({ cleared: provider.name }) : "Delivery log cleared. Session choices and pairings are unchanged.");
  }
  if (sub === "install" || sub === "remove") return install(target, values, sub === "remove");
  if (!["bind", "unbind", "pair", "unpair"].includes(sub)) {
    throw new StapleError(
      "validation",
      `Unknown run hook command "${sub}". Use: status, clear, install, remove, pair, unpair, bind, unbind, ${HOOK_VERBS.join(", ")} (staple run hook --help)`,
    );
  }
  const provider = providerNamed(values.provider ?? "claude");
  const session = (values.session ?? sessionFromEnv(provider, process.env) ?? "").trim();

  if (sub === "pair" || sub === "unpair") {
    if (!provider.assistDelivery) throw new StapleError("validation", `${provider.label} does not support task pairing. Use one of: ${ASSIST_NAMES.join(", ")}.`);
    if (sub === "pair" && !target) throw new StapleError("validation", "Give a ticket to pair.");
    if (values.session && values.code) throw new StapleError("validation", "Select one session.");
    const result = pairHook(
      provider,
      { session: values.code ? undefined : session, code: values.code },
      sub === "pair"
        ? {
            store: resolveWorkspace({ db: values.db, ws: values.ws }).store,
            ref: target!,
            actor: values.actor ?? process.env.STAPLE_AGENT ?? process.env.USER ?? "user",
            remind: !!values.remind,
          }
        : undefined,
    );
    return console.log(
      values.json
        ? JSON.stringify(result)
        : result.paired
          ? `Paired …${result.code} to ${target}. Reminders ${result.reminders ? "on" : "off"}.`
          : "Session unpaired.",
    );
  }
  if (sub === "unbind" && values.run !== undefined) {
    const run = resolveWorkspace({ db: values.db, ws: values.ws }).store.runs().get(values.run);
    const removed = unbindRun(run.id);
    if (values.json) return console.log(JSON.stringify({ runId: run.id, unbound: removed }));
    return console.log(`removed ${removed} binding(s) of run ${run.id}`);
  }
  if (sub === "unbind") {
    const removed = session === "" ? unbindPending(provider.name, process.cwd()) : unbindSession(provider.name, session);
    if (values.json) return console.log(JSON.stringify({ provider: provider.name, session: session || null, unbound: removed }));
    const what = session === "" ? `the pending ${provider.name} binding for ${process.cwd()}` : `${provider.name} session ${session}`;
    return console.log(removed ? `unbound ${what}` : `${what} was not bound`);
  }

  const opened = resolveWorkspace({ db: values.db, ws: values.ws });
  const runs = opened.store.runs();
  const actor = values.actor ?? process.env.STAPLE_AGENT ?? process.env.USER ?? "user";
  const run = values.run !== undefined ? runs.get(values.run) : runs.liveRunOf(actor);
  const showHook = `staple run hook install ${provider.name} --print`;
  if (session === "") {
    const pending = bindPending({ store: opened.store, run, provider: provider.name, cwd: process.cwd() });
    if (values.json) return console.log(JSON.stringify({ ...pending, session: null, pending: true }));
    console.log(
      `pending: the next ${provider.label} stop in ${pending.cwd} binds its session to run ${run.id} (${run.actor} over ${scopeLabel(run.scope)}), until ${pending.expiresAt}`,
    );
    console.log(`  end your turn now: the ${provider.command} hook claims it and hands this session the run's tickets (${showHook} shows the hook)`);
    return;
  }
  const binding = bindSession({ store: opened.store, run, provider: provider.name, session });
  if (values.json) return console.log(JSON.stringify({ ...binding, file: bindingPath(provider.name, session), pending: false }));
  console.log(`bound ${provider.label} session ${session} to run ${run.id} (${run.actor} over ${scopeLabel(run.scope)})`);
  console.log(`  end your turn: the ${provider.command} hook hands this session the run's tickets (${showHook} shows the hook)`);
}

function providerNamed(name: string): HookProvider {
  const provider = HOOK_PROVIDERS[name];
  if (!provider || !Object.hasOwn(HOOK_PROVIDERS, name))
    throw new StapleError("validation", `Unknown hook provider "${name}"; one of: ${PROVIDER_NAMES.join(", ")}.`);
  return provider;
}

// ---------------------------------------------------------------- the hook

function runStopHook(provider: HookProvider, rest: string[]): void {
  let verdict: HookVerdict;
  let delivered = false;
  let stage: HookFailure = "options";
  let id: string | undefined;
  let parsedEvent: ReturnType<HookProvider["parse"]> = null;
  let reportedModel: string | null = null;
  const probeNonce = process.env.STAPLE_HOOK_PROBE?.trim() || null;
  try {
    const { values } = parseArgs({
      args: rest,
      options: {
        observe: { type: "string" },
        assist: { type: "string" },
        autopilot: { type: "string" },
        "max-repeats": { type: "string" },
        "max-blocks": { type: "string" },
      },
    });
    const limits = {
      maxRepeats: positiveInteger(values["max-repeats"], "--max-repeats") ?? DEFAULT_MAX_REPEATS,
      maxBlocks: positiveInteger(values["max-blocks"], "--max-blocks") ?? DEFAULT_MAX_BLOCKS,
    };
    const modeCount = [values.observe, values.assist, values.autopilot].filter((v) => v !== undefined).length;
    if (modeCount > 1) throw new Error("Select one mode.");
    const mode = values.observe !== undefined ? "observe" : values.assist !== undefined ? "assist" : values.autopilot !== undefined ? "autopilot" : null;
    id = values.observe ?? values.assist ?? values.autopilot;
    if (id !== undefined && mode !== null && !installation(provider, id, mode)) {
      if (probeNonce) {
        recordProbe(provider, id, { ok: false, at: nowIso(), nonce: probeNonce, errorKind: "options", message: "Installation receipt not found or mode mismatch." });
      }
      process.stdout.write(provider.render({ action: "allow", why: "unbound", message: null }).stdout);
      return;
    }
    stage = "payload";
    const payload = readPayload();
    const event = provider.parse(payload, process.env);
    parsedEvent = event;
    const rawModel = typeof payload.model === "string" ? payload.model : typeof payload.modelName === "string" ? payload.modelName : null;
    if (rawModel && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(rawModel) && (!event?.session || !rawModel.includes(event.session))) {
      reportedModel = rawModel;
    }
    // Isolated local probe: verify receipt + payload parse + strict allow render with zero side effects.
    if (probeNonce) {
      const ok = !!event?.session;
      recordProbe(provider, id, {
        ok,
        at: nowIso(),
        nonce: probeNonce,
        errorKind: ok ? null : "payload",
        message: ok ? null : "Synthetic probe payload did not parse a session.",
      });
      const output = provider.render({ action: "allow", why: "unbound", message: null });
      process.stdout.write(output.stdout);
      process.exitCode = output.exitCode;
      return;
    }
    // Legacy parsing accepts a missing event tag. Diagnostics need evidence of a real stop.
    const tagged =
      payload.hook_event_name === provider.event ||
      payload.hookEventName === provider.event ||
      (provider.name === "copilot" && (payload.hook_event_name === "Stop" ||
        (typeof payload.stopReason === "string" && typeof payload.sessionId === "string")));
    delivered = tagged && !!event?.session && [payload.session_id, payload.sessionId, payload.conversation_id, payload.conversationId].includes(event.session);
    if (values.assist !== undefined) {
      delivered = delivered && event !== null && !event.subagent && !process.env.STAPLE_RUN_TICKET && provider.assistDelivery?.(payload, event, process.env) === true;
    }
    // An assist hook acts only on evidence of a real stop: anything else could claim a pending binding or take a ticket.
    if (event === null || values.observe !== undefined || (values.assist !== undefined && !delivered)) {
      verdict = { action: "allow", why: "unbound", message: null };
    } else {
      // Assist asks too: a session bound to a run was handed that run's tickets, whatever installed the hook.
      stage = "run";
      verdict = stopHook({
        provider: provider.name,
        event,
        limits,
        env: process.env,
        open: (db) => {
          const { store } = openWorkspace(db);
          return { store, runs: store.runs() };
        },
      });
      if (values.assist !== undefined) {
        if (verdict.why === "unbound") {
          stage = "pairing";
          verdict = assistStop(provider, values.assist, event, limits, reportedModel);
        } else {
          try {
            recordStop(provider, values.assist, event, reportedModel);
          } catch {
            // The run's answer stands: it may have just claimed this session's next ticket.
          }
        }
      }
    }
  } catch (error) {
    if (probeNonce) {
      recordProbe(provider, id, { ok: false, at: nowIso(), nonce: probeNonce, errorKind: stage, message: (error as Error).message });
    }
    verdict = {
      action: "allow",
      why: "error",
      message: `staple run hook ${provider.command} failed, so the session may stop: ${id || stage === "payload" ? "check hook status" : (error as Error).message}`,
    };
  }
  if (!probeNonce && (delivered || verdict.why === "error")) {
    recordDelivery(provider, id, verdict.why === "error" ? stage : undefined);
    if (delivered && verdict.why !== "error" && parsedEvent?.session) {
      recordAgentTurn(stapleHome(), {
        harness: provider.harness,
        sessionRef: sessionRefOf(provider.harness, parsedEvent.session),
        source: "hook",
        endedAt: nowIso(),
        model: reportedModel,
      });
    }
  }
  const output = provider.render(verdict);
  process.stdout.write(output.stdout);
  process.exitCode = output.exitCode;
  if (delivered && verdict.why !== "error" && !probeNonce) collectAfterStop(provider.name);
}

function collectAfterStop(provider: string): void {
  if (provider !== "claude" && provider !== "codex") return;
  try {
    const home = stapleHome();
    const entry = process.argv[1];
    if (!entry || !readConfig(home).config.telemetry.budgetCapture) return;
    const loader = entry.endsWith(".ts") ? ["--import", import.meta.resolve("tsx")] : [];
    const child = spawn(process.execPath, [...loader, entry, "budget", "collect", "--native-only", provider], {
      detached: true, stdio: "ignore", env: { ...process.env, STAPLE_HOME: home },
    });
    child.on("error", () => {});
    child.unref();
  } catch { /* A later background collection retries. */ }
}

/** The payload on stdin as an object. A terminal (a person running it by hand) sends none. */
function readPayload(): Record<string, unknown> {
  if (isatty(0)) return {};
  const text = readStdinToEnd().trim();
  if (text === "") return {};
  const parsed = JSON.parse(text) as unknown;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new StapleError("validation", "The hook payload on stdin is not a JSON object.");
  return parsed as Record<string, unknown>;
}

// ---------------------------------------------------------------- install

function install(
  name: string | undefined,
  values: {
    observe?: boolean;
    assist?: boolean;
    yes?: boolean;
    print?: boolean;
    user?: boolean;
    project?: boolean;
    local?: boolean;
    staple?: string;
    dir?: string;
    json?: boolean;
  },
  remove: boolean,
): void {
  if (name === undefined) throw new StapleError("validation", `run hook install needs a provider: ${PROVIDER_NAMES.join(", ")}.`);
  const provider = providerNamed(name);
  const scopes = HOOK_INSTALL_SCOPES.filter((scope) => values[scope] === true);
  if (scopes.length > 1) throw new StapleError("validation", "Pick one of --user, --project and --local.");
  if (remove && (values.observe || values.assist)) throw new StapleError("validation", "Removal selects the managed entry by scope. Omit mode flags.");
  if (values.assist && (values.observe || !provider.assistDelivery))
    throw new StapleError("validation", `Use --assist alone, with one of: ${ASSIST_NAMES.join(", ")}.`);
  const mode = values.observe ? "observe" : values.assist ? "assist" : null;
  let id = randomBytes(16).toString("hex");
  let command = `${commandWord(values.staple ?? "staple")} run hook ${provider.command}`;
  if (mode) command += ` --${mode} ${id}`;
  const scope: HookInstallScope | undefined = scopes[0];

  if (scope === undefined) {
    if (remove) throw new StapleError("validation", "Select the installation scope to remove.");
    const stanza = hookStanza(provider, command);
    if (values.json) return console.log(JSON.stringify({ provider: provider.name, command, stanza, path: null, action: "print" }));
    return console.log(JSON.stringify(stanza, null, 2));
  }

  const path = provider.settingsPath(scope, resolve(values.dir ?? process.cwd()), process.env);
  if (path === null) throw new StapleError("validation", `${provider.label} has no ${scope} settings file; use --user or --project.`);
  const target = editTarget(path);
  if ("problem" in target) throw new StapleError("validation", target.problem);
  let settings: Record<string, unknown> = {};
  if (existsSync(target.path)) {
    const text = readFileSync(target.path, "utf8");
    let parsed: unknown;
    try {
      parsed = text.trim() === "" ? {} : JSON.parse(text);
    } catch {
      throw new StapleError("validation", `${target.path} is not valid JSON; nothing was written.`);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      throw new StapleError("validation", `${target.path} does not hold a JSON object; nothing was written.`);
    settings = parsed as Record<string, unknown>;
  }
  const existing = managedEntry(provider, path, settings);
  if (remove) {
    if (!existing || !values.yes || values.print) {
      const action = existing ? "would_remove" : "absent";
      return console.log(
        values.json ? JSON.stringify({ provider: name, action }) : existing ? "Would remove the managed hook. Pass --yes to apply." : "No managed entry.",
      );
    }
    existing.remove();
  } else if (existing) {
    if (mode !== existing.mode) throw new StapleError("conflict", "Remove the managed hook before changing modes.");
    command = command.replace(id, existing.id);
    id = existing.id;
  }
  const merged = remove ? settings : existing ? null : mergeHook(provider, settings, command);
  if (mode && !existing && !merged) throw new StapleError("conflict", "An existing stop hook needs manual review before enabling a second mode.");
  const text = `${JSON.stringify(merged ?? settings, null, 2)}\n`;
  if (values.print === true) {
    // Managed setup is often previewed in an agent shell. Never dump unrelated settings.
    const preview = mode ? hookStanza(provider, command) : merged ?? settings;
    if (values.json)
      return console.log(
        JSON.stringify({
          provider: provider.name,
          command,
          path: target.path,
          action: merged === null ? "already_installed" : "would_install",
          settings: preview,
        }),
      );
    return console.log(JSON.stringify(preview, null, 2));
  }
  if (merged === null) {
    if (values.json)
      return console.log(JSON.stringify({ provider: provider.name, command, path: target.path, action: "already_installed", backup: null }));
    return console.log(`already installed: ${target.path} runs "staple run hook ${provider.command}"`);
  }
  let backup: string | null = null;
  let fileMode = 0o644;
  if (existsSync(target.path)) {
    fileMode = statSync(target.path).mode & 0o777;
    const dir = join(stapleHome(), "backups", "hooks");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    backup = join(dir, `${nowIso().replace(/[:.]/g, "-")}-${provider.name}-${scope}-${basename(target.path)}`);
    copyFileSync(target.path, backup);
  }
  if (!remove && mode) rememberInstall(provider, id, mode, path, provider.entry(command));
  try {
    writeFileAtomic(target.path, text, { mode: fileMode });
  } catch (error) {
    if (!remove && mode) forgetInstall(id);
    throw error;
  }
  if (remove && existing) {
    forgetInstall(existing.id);
    return console.log(values.json ? JSON.stringify({ provider: name, action: "removed", backup }) : "Managed hook removed.");
  }
  if (values.json) return console.log(JSON.stringify({ provider: provider.name, command, path: target.path, action: "installed", backup }));
  console.log(`installed: ${target.path} now runs "${command}" on ${provider.event}${backup ? ` (backup ${backup})` : ""}`);
}

/** The staple command as the hook's shell sees it: quoted only when it has to be. */
function commandWord(value: string): string {
  return /^[A-Za-z0-9_./~-]+$/.test(value) ? value : shellQuote(value);
}
