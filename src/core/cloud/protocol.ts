/** Highest workspace protocol this client can speak. */
export const CLIENT_PROTOCOL = 7;

/**
 * Bump WORKER_FOLD_VERSION when folding changes without a new entity kind.
 * Raise MIN_WORKER_FOLD_VERSION when clients need those semantics to negotiate down.
 * Version 2 folds milestone streamContext and foldFields. Version 3 never lowers a ticket's
 * flowStateVersion. The minimum stays 2: the only work that needs 3 is a ticket's place in a flow,
 * which a client holds back from a service below protocol 7 (`checkPendingProtocol`, `sync.ts`).
 */
export const WORKER_FOLD_VERSION = 3;
export const MIN_WORKER_FOLD_VERSION = 2;

/**
 * The vocabulary from design/sync.md, PER PROTOCOL VERSION.
 *
 * This used to be one set with the comment *"additive within a protocol version"*.
 * That claim came from the contract, and the contract was wrong about entities. It
 * is true of FIELDS — an unknown field is stored verbatim and re-emitted, which is
 * what makes a mixed fleet round-trip — but the applying side of an unknown ENTITY
 * is `src/core/cloud/apply.ts`, whose `default` branch throws:
 *
 *     `Operation names entity "…", which this build does not know. Upgrade staple;
 *      nothing was applied.`
 *
 * and the pull loop defers only `ReferentMissing`. So an older device pulling a log
 * containing an entity added after its release does not ignore it — it fails the
 * page and stops converging. `apply.ts` says as much about `lease` and `conflict`,
 * which it no-ops deliberately *"so that a newer device pushing one cannot stall an
 * older device's whole page"*: the throw is the known-bad outcome, and those two
 * were special-cased out of it one at a time.
 *
 * Widening the vocabulary is therefore a protocol change, not an additive one, and
 * it is declared as one. `registration` and `crossLink` require protocol 2, so a
 * protocol-1 client cannot push them and — see `pull.ts` and `snapshot.ts` — cannot
 * be handed them either. It gets 426 with the supported range, which names the
 * remedy, instead of a 400 about an entity it has never heard of.
 */
const ENTITIES_BY_PROTOCOL: ReadonlyArray<readonly [number, ReadonlySet<string>]> = [
  [
    1,
    new Set([
      "issue",
      "comment",
      "document",
      "documentRevision",
      "relation",
      "project",
      "status",
      "kind",
      "setting",
      "milestone",
      "queue",
      "lease",
      "conflict",
    ]),
  ],
  /**
   * The hub registry. The hub is a repository scoped by its own
   * `hub.hubId()`, and these two entities are its whole log — so `backup` is the
   * existing fold and `restore` is the existing snapshot, with no new storage
   * concept anywhere in this service.
   *
   * `registration` is keyed by the workspace's `repositoryId`, the clone-surviving
   * UUID that is the only thing two machines can agree names the same workspace.
   * `crossLink` is keyed by its two workspaces' `repositoryId`s and its two issue
   * identifiers, percent-encoded and joined. That is injective, and it contains no slug,
   * so the same edge is the same entity on two machines that name a workspace differently.
   */
  [2, new Set(["registration", "crossLink"])],
  /**
   * Execution attempts (`design/execution-telemetry.md`). `attempt` is keyed by the attempt's
   * UUID with `create` and `update`; `attemptTransition` by the transition's UUID, `create`
   * only and immutable once written, like `documentRevision`. A new entity kind is a
   * protocol change: a client below 3 is refused a page or a fold that holds one.
   */
  [3, new Set(["attempt", "attemptTransition"])],
  /**
   * Typed file attachments. `attachment` is keyed by the attachment's UUID. `create`
   * carries the metadata and, when the file is small enough, the bytes. `delete`
   * removes it. A new entity kind is a protocol change: a client below 4 is refused
   * a page or a fold that holds one.
   */
  [4, new Set(["attachment"])],
  [5, new Set(["externalResource", "externalLink", "externalStack"])],
  /**
   * The consumer's source verdict log: pins, verifications and the
   * other judgements a consumer ticket records about a source it depends on. `verdict` is
   * keyed by the verdict's UUID, `create` only and immutable once written, like
   * `attemptTransition`: a correction is a new verdict naming the old one in `supersedes`,
   * so two devices judging different sources, or the same one, only ever add rows. A client
   * below 6 is refused a page or a fold that holds one.
   */
  [6, new Set(["verdict"])],
  /**
   * Agent flows. `flow` and `flowProposal` are keyed by UUID and are created, then updated.
   * `flowVersion` (keyed `<flow id>/<version id>`), `flowPublication`, `flowStage` and `flowRecord`
   * (each by UUID) are `create` only and immutable once written. A flow is retired by a field, never deleted,
   * so a ticket pinned to one of its versions can always read it. A client below 7 is refused a
   * page or a fold that holds any of them.
   */
  [7, new Set(["flow", "flowVersion", "flowPublication", "flowProposal", "flowStage", "flowRecord"])],
];

/**
 * The lowest protocol that admits this entity, or null when no version does.
 *
 * Consulted by `pull.ts`, `snapshot.ts` and `backups.ts` as well as by validation,
 * so there is exactly one table saying which entity belongs to which version. Two
 * tables would drift, and the way they would drift is a route serving an entity the
 * validator would have refused.
 */
export function minProtocolFor(entity: string): number | null {
  for (const [protocol, entities] of ENTITIES_BY_PROTOCOL) {
    if (entities.has(entity)) return protocol;
  }
  return null;
}
