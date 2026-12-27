/**
 * The evaluators behind the gates in `registry.ts`: what each one reads of a ticket, and what it
 * makes of it.
 *
 * `read` takes the facts a gate needs from `GateEvidence` (`stage-gates.ts` answers it from the
 * database), as plain JSON. `judge` looks at nothing but those facts, so the facts kept with an
 * outcome give the same verdict on any device and at any time: the copy of a pull request they were
 * read from, which one computer holds, need not be there.
 *
 * Only `met` opens a gate. `unverifiable` is for what cannot be told here: it is never a pass.
 */
import { providerIndependence, sessionIndependence, type Independence, type WriterStamp } from "./independence.js";
import type { Fields } from "./model.js";

export type GateState = "met" | "missing" | "unverifiable";

export interface GateVerdict {
  readonly state: GateState;
  /** What was found and, unless the gate is met, what to do about it. */
  readonly message: string;
  /** Met by a review no session vouches for, which a person allowed (`flows.unverifiedSessions`). */
  readonly unverified?: true;
}

/** Where the ticket is: what a message names. */
export interface GateAbout {
  readonly ref: string;
  readonly stageName: string;
  readonly round: number;
}

/** `judge` takes what `read` returned, or the same facts read back from where they were kept. */
export interface GateEvaluator<Read extends object = object, Judged = never> {
  /** `settings` are the gate's own, defaults filled in. */
  readonly read: (evidence: GateEvidence, settings: Fields) => Read;
  readonly judge: (facts: Judged, about: GateAbout) => GateVerdict;
}

// ------------------------------------------------------------------- the evidence

/** What a gate can ask of a ticket at the stage it is in. */
export interface GateEvidence {
  /** The stage's own settings, defaults filled in. */
  readonly settings: Fields;
  /** False while a line of the ticket's history has not reached this device: what is of this stage and round cannot be told then. */
  synced(): boolean;
  /** Null while nobody holds it. */
  worklog(): WorklogFact | null;
  branch(): string | null;
  /** When the document was last written; null when there is none, or it is blank. */
  documentWrittenAt(key: string): string | null;
  /** The reviews and the checks recorded since the ticket entered the stage, oldest first. */
  reviews(): readonly ReviewFact[];
  checks(): readonly CheckFact[];
  /** Every review that said how many findings it had, at any stage, with the newest answer to each. */
  declaredFindings(): readonly DeclaredFindings[];
  /** The reviewers the stage asked for when the ticket entered it; null when this build cannot read which. */
  reviewers(): readonly ReviewerFact[] | null;
  /** Every session that did the work the stage reviews, in any round; null when this build cannot read whose it was. */
  builders(): readonly BuilderStamp[] | null;
  unverifiedSessions(): "refuse" | "allow";
  /** In the order they were linked. */
  pullRequests(): readonly PullRequestFact[];
  criteria(): { readonly met: number; readonly total: number; readonly unmet: readonly number[] };
  /** The person whose decision this is; null for anyone else's. */
  decidedBy(): string | null;
  /** What one of the coordination gates answers (`coordination/flow-gates.ts`). */
  coordination(gate: string): CoordinationFact;
}

export interface WorklogFact {
  readonly state: "missing" | "incomplete" | "behind" | "current";
  readonly writtenAt: string | null;
}
export interface BuilderStamp extends WriterStamp {
  readonly provider: string | null;
}
export interface ReviewFact extends BuilderStamp {
  readonly id: string;
  readonly reviewer: string;
  /** Null when it was read from a `review:` comment. */
  readonly verdict: string | null;
}
export interface CheckFact {
  readonly id: string;
  readonly actor: string;
  readonly command: string;
  readonly exitCode: number;
}
export interface ReviewerFact {
  readonly id: string;
  readonly name: string;
  readonly independence: string;
}
export interface DeclaredFindings {
  readonly review: string;
  readonly findings: number;
  readonly answers: readonly {
    readonly id: string;
    readonly number: number;
    readonly disposition: string;
    readonly ticket: string | null;
    /** The ticket it was filed as blocks this one. */
    readonly blocks: boolean;
  }[];
}
/** A linked pull request as the copy on this computer has it. */
export interface PullRequestFact {
  readonly key: string;
  readonly url: string;
  readonly state: string | null;
  /** Null, with `headSha`, when there is no copy with its head here. */
  readonly branch: string | null;
  readonly headSha: string | null;
  /** The commit it was merged as, where the provider said. */
  readonly mergeCommit: string | null;
  readonly checks: { readonly state: string; readonly failing: readonly string[] } | null;
  /** Why there are none: `none` ran on the head, or the connection could not read them (`unreadable`). Null when the copy does not say. */
  readonly noChecks: string | null;
  readonly fetchedAt: string | null;
  /** How old the copy is, once it is too old to go by; null while it is not. */
  readonly staleMinutes: number | null;
}
export interface CoordinationFact {
  readonly passed: boolean;
  readonly reason: string;
  readonly blocking: readonly { readonly ref: string; readonly state: string }[];
  readonly notes: readonly string[];
}

// ---------------------------------------------------------------------- verdicts

const met = (message: string): GateVerdict => ({ state: "met", message });
const missing = (message: string): GateVerdict => ({ state: "missing", message });
const unverifiable = (message: string): GateVerdict => ({ state: "unverifiable", message });

const notSynced = (ref: string) => unverifiable(`Not all of ${ref}'s history has synced to this computer, so what was recorded at this stage cannot be told. Sync, and look again.`);

/** Of several verdicts, the one that holds the gate shut, saying why for each that does. */
function together(verdicts: readonly GateVerdict[], none: string): GateVerdict {
  const state = (["missing", "unverifiable"] as const).find((each) => verdicts.some((verdict) => verdict.state === each)) ?? "met";
  return {
    state, message: verdicts.filter((verdict) => verdict.state !== "met" || state === "met").map(({ message }) => message).join(" ") || none,
    ...(state === "met" && verdicts.some(({ unverified }) => unverified) ? { unverified: true as const } : {}),
  };
}

const evaluator = <Facts extends object>(read: (evidence: GateEvidence) => Facts, judge: (facts: Facts, about: GateAbout) => GateVerdict): GateEvaluator<Facts, Facts> => ({ read, judge });
const short = (id: string): string => id.slice(0, 8);
export const listed = (values: readonly string[]): string => (values.length < 2 ? values.join("") : `${values.slice(0, -1).join(", ")} and ${values.at(-1)}`);

export const worklogCurrent = evaluator((evidence) => ({ worklog: evidence.worklog() }), ({ worklog }, { ref }) => {
  if (worklog === null) return missing(`Nobody holds ${ref}. Claim it, then checkpoint.`);
  const checkpoint = `staple checkpoint ${ref} --done "..." --next "..." --files "..."`;
  switch (worklog.state) {
    case "current": return met(`The worklog was written ${worklog.writtenAt}.`);
    case "missing": return missing(`${ref} has no worklog since it was claimed. Write one: ${checkpoint}`);
    case "incomplete": return missing(`The worklog leaves Done, Next or Files touched empty. Fill them in: ${checkpoint}`);
    default: return missing(`Work went on for over an hour after the worklog was written (${worklog.writtenAt}). Checkpoint: ${checkpoint}`);
  }
});

const nameBranch = (ref: string) => `${ref} names no branch. Record it: staple branch ${ref} <name>`;

export const branchSet = evaluator((evidence) => ({ branch: evidence.branch() }), ({ branch }, { ref }) =>
  branch === null ? missing(nameBranch(ref)) : met(`The branch is ${branch}.`));

export const planPresent = evaluator((evidence) => ({ writtenAt: evidence.documentWrittenAt("plan") }), ({ writtenAt }, { ref }) =>
  writtenAt === null ? missing(`${ref} has no plan document. Write one: staple doc ${ref} plan --put <file>`) : met(`The plan was written ${writtenAt}.`));

const plain = (command: string): string => command.trim().replace(/\s+/g, " ");

/** The newest run counts. Where the stage names a command, only a run of exactly that one does: "npm test || true" is another. */
export const checkEvidence = evaluator((evidence) => {
  const { command } = evidence.settings;
  const asked = typeof command === "string" && command.trim() !== "" ? plain(command) : null;
  const run = evidence.checks().filter((check) => asked === null || plain(check.command) === asked).at(-1);
  return { synced: evidence.synced(), asked, run: run ? { id: run.id, recordedBy: "agent", actor: run.actor, exitCode: run.exitCode } : null };
}, ({ synced, asked, run }, { ref, stageName }) => {
  if (!synced) return notSynced(ref);
  const record = `staple flow evidence ${ref} --command "${asked ?? "..."}" --exit 0 --summary "..."`;
  if (run === null) return missing(`No run of ${asked === null ? "a check" : `"${asked}"`} is recorded at ${stageName} in this round. Run it as it stands and record what it returned: ${record}`);
  return run.exitCode === 0 ? met(`Exit 0, as the agent ${run.actor} recorded it.`)
    : missing(`The newest run recorded at ${stageName} returned exit ${run.exitCode}. Fix it, run it again and record that: ${record}`);
});

const recordReview = (ref: string, reviewer: string) => `staple flow review ${ref} --reviewer ${reviewer} --verdict <pass|changes> --findings <N>`;

export const reviewRecorded = evaluator((evidence) => {
  const review = evidence.reviews().at(-1);
  return { synced: evidence.synced(), review: review ? { id: review.id, reviewer: review.reviewer, verdict: review.verdict } : null };
}, ({ synced, review }, { ref, stageName }) => !synced ? notSynced(ref) :
  review === null ? missing(`No review is recorded since ${ref} came to ${stageName}. Record one: ${recordReview(ref, "<name>")}`) : met(`${review.reviewer} reviewed it.`));

const named = (value: string): string => value.trim().toLowerCase();
const BEST: readonly Independence[] = ["independent", "unverified", "same"];

/** Each reviewer the stage asked for with the reviews it recorded, oldest first. */
const askedReviews = (evidence: GateEvidence) => {
  const reviews = evidence.reviews();
  return evidence.reviewers()?.map((reviewer) => ({
    ...reviewer,
    reviews: reviews.filter((review) => [reviewer.id, reviewer.name].some((name) => named(name) === named(review.reviewer)))
      .map(({ id, verdict, session, sharedSession, process, provider }) => ({ id, verdict, session, sharedSession, process, provider })),
  })) ?? null;
};
type AskedReviewer = NonNullable<ReturnType<typeof askedReviews>>[number];

const cannotReadReviewers = (stageName: string) => unverifiable(`This Staple cannot read which reviewers ${stageName} asks for. Update Staple.`);
const cannotReadWork = (ref: string) => unverifiable(`${ref} was worked under a version of its flow this computer cannot read, so who did the work cannot be told. Sync, or update Staple.`);

/** How far apart each of a reviewer's reviews is from the work, as the stage asks it to be. */
const howApart = ({ independence, reviews }: AskedReviewer, builders: readonly BuilderStamp[]): Independence[] =>
  reviews.map((review) => (independence === "provider"
    ? providerIndependence(review.provider, builders.map((builder) => builder.provider))
    : sessionIndependence(review, builders)));

/** One review for each reviewer the stage asked for, written apart from the work: the best one it has counts. */
export const independentReview = evaluator((evidence) => ({
  synced: evidence.synced(), unverifiedSessions: evidence.unverifiedSessions(), builders: evidence.builders(), reviewers: askedReviews(evidence),
}), ({ synced, unverifiedSessions, builders, reviewers }, { ref, stageName }) => {
  if (!synced) return notSynced(ref);
  if (reviewers === null) return cannotReadReviewers(stageName);
  if (builders === null) return cannotReadWork(ref);
  return together(reviewers.map((reviewer): GateVerdict => {
    const { id, name, independence, reviews } = reviewer;
    if (reviews.length === 0) return missing(`${name} has recorded no review since ${ref} came to ${stageName}: ${recordReview(ref, id)}`);
    if (independence === "none") return met(`${name} reviewed it.`);
    if (independence !== "session" && independence !== "provider") return unverifiable(`This Staple does not know what the review by ${name} has to be apart from. Update Staple.`);
    const provider = independence === "provider";
    const found = howApart(reviewer, builders);
    const from = provider ? "another provider" : "another session";
    switch (BEST.find((each) => found.includes(each))) {
      case "independent": return met(`${name} reviewed it from ${from}.`);
      case "same": return missing(`The review by ${name} comes from the ${provider ? "provider" : "session"} that did the work. Have ${from} review it: ${recordReview(ref, id)}`);
      default: return unverifiedSessions === "allow"
        ? { ...met(`${name} reviewed it. Nothing shows that it was ${from}, which this workspace allows.`), unverified: true }
        : unverifiable(`Nothing shows that the review by ${name} comes from ${from} than the work. Review it from an agent whose harness reports its session, or ask a person to allow it (flows.unverifiedSessions).`);
    }
  }), "The stage asks for no reviewer.");
});

export const findingsClassified = evaluator((evidence) => ({ reviews: evidence.declaredFindings() }), ({ reviews }, { ref }) => {
  const open: string[] = [];
  const loose: string[] = [];
  for (const { review, findings, answers } of reviews) {
    for (let number = 1; number <= findings; number += 1) {
      const answer = answers.find((each) => each.number === number);
      const which = `${number} of review ${short(review)}`;
      if (!answer) open.push(which);
      else if (answer.disposition === "blocker" && !answer.blocks) loose.push(which);
    }
  }
  if (open.length + loose.length === 0) {
    const total = reviews.reduce((sum, { findings }) => sum + findings, 0);
    return met(total === 0 ? "No review has a finding to answer." : total === 1 ? "The one finding is answered." : `All ${total} findings are answered.`);
  }
  return missing([
    ...(open.length ? [`Not answered: finding ${listed(open)}. Answer each: staple flow finding ${ref} --review <id> --n <K> --disposition <fix-here|blocker|follow-up|independent|note-only>`] : []),
    ...(loose.length ? [`Answered as a blocker without a ticket that blocks ${ref}: finding ${listed(loose)}. File it with staple new "..." --found-in ${ref} --blocks, and answer again with --ticket.`] : []),
  ].join(" "));
});

/** The ones opened for the branch: every live one, or where there is none the newest that was merged. One closed without merging is no longer one. */
function onBranch(branch: string | null, linked: readonly PullRequestFact[]): PullRequestFact[] {
  const own = linked.filter((each) => branch !== null && each.branch === branch && each.state !== "closed");
  const live = own.filter((each) => each.state !== "merged");
  return live.length ? live : own.slice(-1);
}
const unread = (linked: readonly PullRequestFact[]): string[] => linked.filter((each) => each.branch === null).map(({ key }) => key);
const discover = (ref: string) => `staple integrations discover --ref ${ref}`;
const noPullRequest = (ref: string, branch: string) => `No pull request on ${branch} is linked to ${ref}. Open one, then link it: ${discover(ref)}`;
/** Its branch is unknown, so it may be on the ticket's. */
const noCopy = (ref: string, keys: readonly string[]) => `There is no copy of ${listed(keys)} on this computer that names its branch. Read it where the provider is connected: ${discover(ref)}`;

export const prLinked = evaluator((evidence) => {
  const branch = evidence.branch();
  const linked = evidence.pullRequests();
  const pr = onBranch(branch, linked).at(-1);
  return { branch, pr: pr?.url ?? null, key: pr?.key ?? null, unread: unread(linked) };
}, ({ branch, key, unread }, { ref }) => {
  if (branch === null) return missing(nameBranch(ref));
  if (key !== null) return met(`${key} is on ${branch}.`);
  return unread.length ? unverifiable(noCopy(ref, unread)) : missing(noPullRequest(ref, branch));
});

const age = (minutes: number): string =>
  minutes < 120 ? `${minutes} minutes` : minutes < 48 * 60 ? `${Math.floor(minutes / 60)} hours` : `${Math.floor(minutes / 1440)} days`;

const tooOld = (ref: string, key: string, minutes: number): string => `The copy of ${key} here is ${age(minutes)} old, too old to go by. Read it again: ${discover(ref)}`;

const UNKNOWN_CHECKS: Readonly<Record<string, string>> = {
  none: "No check ran on",
  unreadable: "The connection to the provider may not read the checks on",
};

/** Of every pull request {@link onBranch} finds: one that passes does not speak for another. */
export const checksPassing = evaluator((evidence) => {
  const branch = evidence.branch();
  const linked = evidence.pullRequests();
  return {
    branch,
    prs: onBranch(branch, linked).map(({ url, key, state, headSha, checks, noChecks, fetchedAt, staleMinutes }) =>
      ({ pr: url, key, merged: state === "merged", headSha, state: checks?.state ?? null, failing: checks?.failing ?? [], noChecks, fetchedAt, staleMinutes })),
    unread: unread(linked),
  };
}, ({ branch, prs, unread }, { ref }) => {
  if (branch === null) return missing(nameBranch(ref));
  if (prs.length === 0 && unread.length === 0) return missing(noPullRequest(ref, branch));
  return together([
    ...prs.map(({ key, headSha, state, failing, noChecks, staleMinutes }): GateVerdict => {
      if (staleMinutes !== null) return unverifiable(tooOld(ref, key, staleMinutes));
      const head = `${key} at ${headSha!.slice(0, 7)}`;
      switch (state) {
        case "passing": return met(`Every check on ${head} passes.`);
        case "failing": return missing(failing.length ? `Failing on ${head}: ${listed(failing)}. Fix ${failing.length === 1 ? "it" : "them"} and push.` : `A check fails on ${head}. Fix it and push.`);
        case "pending": return missing(`Checks are still running on ${head}. Wait for them.`);
        default: return unverifiable(`${UNKNOWN_CHECKS[noChecks ?? ""] ?? "The copy here has no checks for"} ${head}. Once one can be read, look again: ${discover(ref)}`);
      }
    }),
    ...(unread.length ? [unverifiable(noCopy(ref, unread))] : []),
  ], "");
});

export const criteriaMarked = evaluator((evidence) => evidence.criteria(), ({ met: marked, total, unmet }, { ref }) => {
  if (total === 0) return met(`${ref} has no acceptance criteria.`);
  return unmet.length === 0 ? met(`All ${total} acceptance criteria are met.`)
    : missing(`${marked} of ${total} acceptance criteria are marked met. Mark ${listed(unmet.map(String))} with its evidence: staple criteria ${ref} --mark <n> met --evidence <what shows it>`);
});

export const personDecision = evaluator((evidence) => ({ owner: String(evidence.settings.owner ?? ""), decidedBy: evidence.decidedBy() }), ({ owner, decidedBy }, { stageName }) =>
  decidedBy === null ? missing(`${stageName} waits on a decision by ${owner || "a person"}. An agent cannot make it.`) : met(`${decidedBy} decided.`));

// ------------------------------------------------------ what one outcome asks itself

/**
 * Every reviewer the stage asked for says pass. Asked of an outcome that sends the work on, whatever
 * gates the stage has: `review-recorded` and `independent-review` count a review and not its verdict.
 * The last word of each reviewer counts, and one written apart from the work is only taken back by
 * another written as far apart, so nobody passes their own work over somebody else's changes.
 */
export const reviewersPass = evaluator((evidence) => ({ synced: evidence.synced(), builders: evidence.builders(), reviewers: askedReviews(evidence) }), ({ synced, builders, reviewers }, { ref, stageName }) => {
  if (!synced) return notSynced(ref);
  if (reviewers === null) return cannotReadReviewers(stageName);
  if (builders === null) return cannotReadWork(ref);
  const open = reviewers.flatMap((reviewer): string[] => {
    const { id, name, independence, reviews } = reviewer;
    const found = howApart(reviewer, builders);
    const best = independence === "none" ? undefined : BEST.find((each) => found.includes(each));
    const said = [reviews.at(-1), reviews.filter((_, index) => best === undefined || found[index] === best).at(-1)].map((review) => review?.verdict);
    if (said.every((verdict) => verdict === "pass")) return [];
    return [said.includes("changes") ? `${name} asks for changes. Record the outcome that sends ${ref} back, or have ${name} review it again: ${recordReview(ref, id)}`
      : `${name} has given no verdict since ${ref} came to ${stageName}: ${recordReview(ref, id)}`];
  });
  return open.length ? missing(open.join(" ")) : met(reviewers.length ? `${listed(reviewers.map(({ name }) => name))} passed it.` : "The stage asks for no reviewer.");
});

/** The pull request on the ticket's branch is merged, as a copy that is not too old has it. */
export const pullRequestMerged = evaluator((evidence) => {
  const branch = evidence.branch();
  const linked = evidence.pullRequests();
  const pr = onBranch(branch, linked).at(-1);
  return {
    branch, pr: pr?.url ?? null, key: pr?.key ?? null, headSha: pr?.headSha ?? null, mergeCommit: pr?.mergeCommit ?? null, state: pr?.state ?? null,
    fetchedAt: pr?.fetchedAt ?? null, staleMinutes: pr?.staleMinutes ?? null, unread: unread(linked),
  };
}, ({ branch, key, state, staleMinutes, unread }, { ref }) => {
  if (branch === null) return missing(nameBranch(ref));
  if (key === null) return unread.length ? unverifiable(noCopy(ref, unread)) : missing(noPullRequest(ref, branch));
  if (staleMinutes !== null) return unverifiable(tooOld(ref, key, staleMinutes));
  return state === "merged" ? met(`${key} is merged.`) : missing(`${key} is ${state ?? "in a state this computer does not know"}, not merged. Merge it, then record this again.`);
});

/** One of the coordination gates, by its id. */
export const coordinated = (gate: string) => evaluator((evidence) => evidence.coordination(gate), ({ passed, reason, blocking, notes }) => {
  const more = notes.length ? ` Not checked: ${listed(notes)}.` : "";
  return passed ? met(`${reason}.${more}`) : missing(`${reason}: ${listed(blocking.map(({ ref, state }) => `${ref} (${state})`))}. Settle each one.${more}`);
});
