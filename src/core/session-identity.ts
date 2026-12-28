/**
 * Which agent session is acting, for the attempts it opens and writes to.
 *
 * What the caller states always wins. The rest comes from the ACP bridge that started this
 * MCP server (`bridgeIdentity`), else from the one variable an agent CLI exports its session
 * id in (`HookProvider.sessionEnv`). A stop hook hashes the same id, so a checkout made here
 * is recognized on that session's next stop without a pairing command (`hook-pairing.ts`).
 *
 * Only the hash leaves this module, never the raw id, and an environment that names more
 * than one session names none: one agent CLI started inside another inherits the outer one's
 * variables, and which of the two is writing is not ours to guess. Nothing here throws.
 */
import { agentName, bridgeIdentity } from "./acp.js";
import { harnessProcessRef } from "./harness-process.js";
import { withSessionLock } from "./hook-pairing.js";
import { HOOK_PROVIDERS, rootSessionIdsFromEnv, sessionIdsFromEnv, sharesSession } from "./run-hook-providers.js";
import type { WorkspaceStore } from "./store.js";
import { HARNESS_PROVIDER, observedBinding, type AttemptOptions } from "./telemetry/attempts.js";
import { latestSessionOf } from "./telemetry/attempt-records.js";
import { sessionRefOf } from "./telemetry/formats.js";

type SessionIdentity = NonNullable<ReturnType<typeof bridgeIdentity>>;
type IdentityOptions = Pick<AttemptOptions, "harness" | "harnessSession" | "sessionRef" | "model" | "provider" | "account">;

/** Where to look beyond what the caller stated. */
export interface IdentitySource {
  /** The MCP client's own name (`clientInfo.name`). */
  clientName?: string;
  env?: NodeJS.ProcessEnv;
}

/** The session an agent CLI's variables name, or undefined when they name none or disagree. */
export function envSessionIdentity(env: NodeJS.ProcessEnv = process.env, idsOf: typeof sessionIdsFromEnv = sessionIdsFromEnv): SessionIdentity | undefined {
  const named = Object.values(HOOK_PROVIDERS).flatMap(({ harness, ...provider }) =>
    idsOf(provider, env).map((id) => ({ harness, sessionRef: sessionRefOf(harness, id) })),
  );
  return named.length === 1 ? named[0] : undefined;
}

/**
 * `reported` completed from the environment. A detected session is added only where it does
 * not contradict what was stated: `--harness codex` in a Claude Code shell stays a Codex
 * attempt with no session.
 */
export function identityOptions(reported: IdentityOptions = {}, { clientName, env = process.env }: IdentitySource = {}): IdentityOptions {
  const client = agentName(clientName);
  const bridge = bridgeIdentity(env);
  const exported = bridge ? undefined : envSessionIdentity(env);
  const states = (session: SessionIdentity) =>
    reported.harnessSession === undefined || sessionRefOf(session.harness, reported.harnessSession) === session.sessionRef;
  // An MCP client that names itself another agent did not export these variables.
  const detected = bridge ?? (exported && states(exported) && (client === undefined || client === exported.harness) ? exported : undefined);
  const harness = reported.harness ?? detected?.harness ?? client;
  const session = detected && detected.harness === harness && states(detected) ? detected : undefined;
  // The bridge's account is used whole, and a provider without an account would refuse the checkout.
  const billed = session?.account !== undefined && [undefined, session.account].includes(reported.account) && [undefined, session.provider].includes(reported.provider);
  return {
    ...(billed ? { account: session.account, ...(session.provider !== undefined ? { provider: session.provider } : {}) } : {}),
    ...(session ? { sessionRef: session.sessionRef } : {}),
    ...(session?.model !== undefined ? { model: session.model } : {}),
    ...(harness !== undefined ? { harness } : {}),
    ...reported,
  };
}

/** Defaults for single-provider harnesses. Gemini CLI does not identify a billing account. */
const MODEL_PROVIDER = new Map([...HARNESS_PROVIDER, ["gemini", "google"]]);

/** Keep vendor tokens in qualified model IDs such as us.anthropic.claude-opus and openai/o5. */
function providerForModel(model: string): string | undefined {
  const tokens = model.toLowerCase().split(/[/:._\s-]+/);
  const vendor = tokens.find((token) => token === "anthropic" || token === "openai" || token === "google");
  if (vendor) return vendor;
  if (tokens.includes("claude")) return "anthropic";
  if (tokens.includes("gemini")) return "google";
  if (tokens.some((token) => /^(gpt|chatgpt|codex|o[1345])$/.test(token))) return "openai";
  return undefined;
}

function sessionProvider({ harness, provider, model }: SessionIdentity): string | null {
  if (provider !== undefined) return provider;
  const fallback = MODEL_PROVIDER.get(harness) ?? null;
  if (model?.trim()) return providerForModel(model) ?? fallback;
  // Antigravity shells export only a conversation ID. Assume Google only when no model is
  // reported, since Antigravity can also run other providers' models.
  return harness === "antigravity" ? "google" : fallback;
}

/**
 * Who wrote a record, as far as its environment says. The harness reports it about itself and
 * anyone who can set a variable can change it, so it is a guard against taking an agent's review
 * of its own work for another's by accident, not proof of who wrote anything.
 */
export interface SessionStamp {
  /** The harness session, hashed; null when none is known, and then so are `provider` and `model`. */
  session: string | null;
  /** Whether the harness gives that session to every sub-agent under one root (`rootSessionEnv`), so another session is another agent. */
  sharedSession: boolean;
  /** The agent program it ran under on its machine, hashed (`harness-process.ts`); null when none was found. */
  process: string | null;
  provider: string | null;
  model: string | null;
  /** On a claim alone: a run took the ticket, for a session that may only start after. */
  run?: true;
}

/** The stamp for a record this process writes. A sub-agent shares its parent's session and program, so both stamp alike. */
export function sessionStamp({ clientName, env = process.env, process: program = harnessProcessRef() }: StampSource = {}): SessionStamp {
  const client = agentName(clientName);
  const exported = envSessionIdentity(env, rootSessionIdsFromEnv);
  // An MCP client that names itself another agent did not export these variables.
  const bridge = bridgeIdentity(env);
  const session = bridge ?? (client === undefined || client === exported?.harness ? exported : undefined);
  if (session === undefined) return { session: null, sharedSession: false, process: program, provider: null, model: null };
  const { harness, sessionRef, model } = session;
  return {
    session: sessionRef, sharedSession: !bridge && sharesSession(harness, env), process: program,
    provider: sessionProvider(session),
    model: model ?? null,
  };
}

/** `process`: the agent program to stamp, in place of the one this process runs under. */
export interface StampSource extends IdentitySource {
  process?: string | null;
}

/**
 * After the holder's own comment or checkpoint: give its running attempt the session writing
 * it, when the attempt has none (a checkout made before the session was known, or by a run).
 * The attach guards decide (`AttemptLedger.attachSession`): a session already recorded, a
 * different agent, another worker of the same session and a driven run are all left alone.
 * The machine-wide lock keeps two workspaces from both finding the session free. Best effort,
 * because the write it follows has already landed: a lock it cannot take skips the attribution.
 */
export function attachHolderSession(store: WorkspaceStore, ref: string, actor: string, source: IdentitySource = {}): void {
  try {
    const { harness, sessionRef, model } = identityOptions({}, source);
    if (harness === undefined || sessionRef === undefined) return;
    const issue = store.getIssue(ref);
    const current = store.attemptSummary(issue.id).current;
    // Most writes stop here, without the lock. The attachment checks again under it.
    if (issue.checkoutAgent !== actor || !current || latestSessionOf(current.harness, store.attemptTransitions(current.id))) return;
    withSessionLock(() =>
      store.attachHookSession(store.hookTarget(issue.id, actor), { harness, sessionRef, model, observedBinding: observedBinding(harness), onlyIfMissing: true }),
    );
  } catch {
    // Attribution never costs the holder its comment or checkpoint.
  }
}
