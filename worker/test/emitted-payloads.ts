/**
 * One real payload per entity and verb the workspace client emits (STA-262). GENERATED.
 *
 * `test/cloud-emitter-payloads.test.ts` drives every emitter — the seed, the journal
 * seam through every store, the lease claim, and the conflict resolver's three verbs —
 * through the real sync engine into the fake service, and compares what arrived with
 * this list. `worker/test/push.test.ts` pushes every entry through the real Worker. So a
 * payload a real emitter sends and the Worker refuses fails one suite or the other.
 *
 * Minted ids are replaced with one fixed UUID and wall-clock times with one fixed time,
 * so the list is stable from run to run. Nothing else is touched.
 *
 * Do not edit by hand. Regenerate from the repository root with
 *
 *     STAPLE_WRITE_EMITTED_PAYLOADS=1 npx vitest run test/cloud-emitter-payloads.test.ts
 *
 * NO IMPORTS, for the same reason as `registry-fixture.ts`: it is the one kind of file
 * both tsconfigs can compile.
 */

export const EMITTED_PAYLOADS: ReadonlyArray<{
  entity: string;
  verb: string;
  payload: Record<string, unknown>;
}> = [
  {
    "entity": "attachment",
    "verb": "create",
    "payload": {
      "issueId": "00000000-0000-4000-8000-000000000000",
      "filename": "note.txt",
      "mediaType": "text/plain",
      "size": 4,
      "sha256": "9b75290f6a6359a2a3471022cbba4b724e45105b313ae8f6c103a2f79e82a857",
      "author": "emitter",
      "caption": "a log",
      "byteSync": "inline",
      "createdAt": "2026-09-10T00:00:00.000Z",
      "bytes": "bG9nCg=="
    }
  },
  {
    "entity": "attachment",
    "verb": "delete",
    "payload": {
      "issueId": "00000000-0000-4000-8000-000000000000",
      "filename": "note.txt"
    }
  },
  {
    "entity": "attempt",
    "verb": "create",
    "payload": {
      "issueId": "00000000-0000-4000-8000-000000000000",
      "agent": "emitter",
      "role": "worker",
      "state": "running",
      "outcome": null,
      "endReason": null,
      "endDetection": null,
      "endedBy": null,
      "endedAt": null,
      "endedAtSource": null,
      "openedBy": "checkout",
      "resumesAttemptId": null,
      "startedAt": "2026-09-10T00:00:00.000Z",
      "deviceId": "device-a",
      "claim": {
        "scope": "local",
        "fencingToken": null
      },
      "harness": null,
      "providerBinding": null,
      "estimateAtStart": {
        "estimatedSeconds": null,
        "source": "none"
      },
      "idempotencyKey": null,
      "provenance": "recorded",
      "missing": {
        "harness": "not_supplied",
        "providerBinding": "not_supplied"
      }
    }
  },
  {
    "entity": "attempt",
    "verb": "update",
    "payload": {
      "state": "ended",
      "outcome": "yielded",
      "endReason": "released",
      "endDetection": "reported",
      "endedBy": "emitter",
      "endedAt": "2026-09-10T00:00:00.000Z",
      "endedAtSource": "mutation"
    }
  },
  {
    "entity": "attemptTransition",
    "verb": "create",
    "payload": {
      "attemptId": "00000000-0000-4000-8000-000000000000",
      "kind": "attempt_started",
      "at": "2026-09-10T00:00:00.000Z",
      "actor": "emitter",
      "detection": null,
      "reason": null,
      "detail": {
        "openedBy": "checkout",
        "resumesAttemptId": null
      },
      "concurrency": {
        "observedAt": "2026-09-10T00:00:00.000Z",
        "scope": "device",
        "openAttemptsInWorkspace": 1,
        "openAttemptsInWorkspaceByRole": {
          "worker": 1,
          "orchestrator": 0
        },
        "storedOpenAttemptsStartedHere": null,
        "storedOpenAttemptsStartedHereByRole": null,
        "storedOpenAttemptsOnAccountStartedHere": null,
        "workspaceSyncedThrough": "2026-09-10T00:00:00.000Z",
        "missing": {
          "storedOpenAttemptsStartedHere": "source_unavailable",
          "storedOpenAttemptsStartedHereByRole": "source_unavailable",
          "storedOpenAttemptsOnAccountStartedHere": "no_provider_binding"
        }
      }
    }
  },
  {
    "entity": "comment",
    "verb": "create",
    "payload": {
      "issueId": "00000000-0000-4000-8000-000000000000",
      "author": "past",
      "authorType": "user",
      "body": "an old comment",
      "idempotencyKey": null,
      "deletedAt": null,
      "createdAt": "2026-09-10T00:00:00.000Z"
    }
  },
  {
    "entity": "conflict",
    "verb": "update",
    "payload": {
      "resolvedAt": "2026-09-10T00:00:00.000Z",
      "resolvedBy": "vp",
      "value": [
        "00000000-0000-4000-8000-000000000000",
        "00000000-0000-4000-8000-000000000000"
      ],
      "entity": "queue",
      "targetId": "@plan",
      "field": "order",
      "entries": {
        "00000000-0000-4000-8000-000000000001": {
          "addedBy": "emitter",
          "addedAt": "2026-09-10T00:00:00.000Z",
          "note": null
        },
        "00000000-0000-4000-8000-000000000002": {
          "addedBy": "past",
          "addedAt": "2026-09-10T00:00:00.000Z",
          "note": null
        }
      }
    }
  },
  {
    "entity": "documentRevision",
    "verb": "create",
    "payload": {
      "issueId": "00000000-0000-4000-8000-000000000000",
      "key": "notes",
      "revision": 1,
      "body": "old notes",
      "title": null,
      "changeSummary": null,
      "author": "past",
      "createdAt": "2026-09-10T00:00:00.000Z",
      "instructions": false
    }
  },
  {
    "entity": "flow",
    "verb": "create",
    "payload": {
      "scope": {
        "kind": "issue",
        "id": "00000000-0000-4000-8000-000000000000"
      },
      "draft": null,
      "headVersionId": null,
      "protected": false,
      "settings": null,
      "retiredAt": null,
      "createdBy": "emitter",
      "createdAt": "2026-09-10T00:00:00.000Z",
      "updatedAt": "2026-09-10T00:00:00.000Z"
    }
  },
  {
    "entity": "flow",
    "verb": "update",
    "payload": {
      "headVersionId": "fv_ce5c3fb0054744459ee1e2afef0cd1f0b0769893f3095d9ac573697b70def629",
      "updatedAt": "2026-09-10T00:00:00.000Z",
      "collectionBases": {
        "headVersionId": null
      }
    }
  },
  {
    "entity": "flowProposal",
    "verb": "create",
    "payload": {
      "flowId": "00000000-0000-4000-8000-000000000000",
      "baseVersionId": "fv_ce5c3fb0054744459ee1e2afef0cd1f0b0769893f3095d9ac573697b70def629",
      "stored": "{\"fields\":{},\"name\":\"Build\",\"schema\":1,\"stages\":[]}",
      "note": null,
      "proposedBy": "emitter",
      "createdAt": "2026-09-10T00:00:00.000Z",
      "decision": null,
      "updatedAt": "2026-09-10T00:00:00.000Z"
    }
  },
  {
    "entity": "flowProposal",
    "verb": "update",
    "payload": {
      "decision": {
        "state": "dismissed",
        "by": "emitter",
        "at": "2026-09-10T00:00:00.000Z",
        "note": "Not yet"
      },
      "updatedAt": "2026-09-10T00:00:00.000Z",
      "collectionBases": {
        "decision": null
      }
    }
  },
  {
    "entity": "flowPublication",
    "verb": "create",
    "payload": {
      "flowId": "00000000-0000-4000-8000-000000000000",
      "versionId": "fv_ce5c3fb0054744459ee1e2afef0cd1f0b0769893f3095d9ac573697b70def629",
      "author": "emitter",
      "note": "first",
      "publishedAt": "2026-09-10T00:00:00.000Z"
    }
  },
  {
    "entity": "flowRecord",
    "verb": "create",
    "payload": {
      "issueId": "00000000-0000-4000-8000-000000000000",
      "type": "review",
      "flowId": "00000000-0000-4000-8000-000000000000",
      "versionId": "fv_ce5c3fb0054744459ee1e2afef0cd1f0b0769893f3095d9ac573697b70def629",
      "stage": "build",
      "round": 1,
      "actor": "emitter",
      "session": null,
      "provider": null,
      "model": null,
      "data": {
        "reviewer": "security",
        "verdict": "pass",
        "findings": 0,
        "note": null
      },
      "at": "2026-09-10T00:00:00.000Z"
    }
  },
  {
    "entity": "flowStage",
    "verb": "create",
    "payload": {
      "issueId": "00000000-0000-4000-8000-000000000000",
      "flowId": "00000000-0000-4000-8000-000000000000",
      "versionId": "fv_ce5c3fb0054744459ee1e2afef0cd1f0b0769893f3095d9ac573697b70def629",
      "stage": "build",
      "round": 1,
      "kind": "enter",
      "outcome": null,
      "toStage": null,
      "stateVersion": 1,
      "actor": "emitter",
      "session": null,
      "gates": null,
      "conditions": null,
      "evidenceIds": null,
      "reviewIds": null,
      "note": null,
      "detail": null,
      "at": "2026-09-10T00:00:00.000Z"
    }
  },
  {
    "entity": "flowVersion",
    "verb": "create",
    "payload": {
      "flowId": "00000000-0000-4000-8000-000000000000",
      "versionId": "fv_ce5c3fb0054744459ee1e2afef0cd1f0b0769893f3095d9ac573697b70def629",
      "number": 1,
      "stored": "{\"fields\":{},\"name\":\"Build\",\"schema\":1,\"stages\":[]}",
      "author": "emitter",
      "note": "first",
      "publishedAt": "2026-09-10T00:00:00.000Z"
    }
  },
  {
    "entity": "issue",
    "verb": "create",
    "payload": {
      "identifier": "TST-1",
      "title": "Old epic",
      "normalizedTitle": "old epic",
      "description": null,
      "status": "backlog",
      "statusVersion": 0,
      "priority": "medium",
      "parentId": null,
      "depth": 0,
      "assignee": null,
      "createdBy": null,
      "labels": [
        "old"
      ],
      "acceptanceCriteria": null,
      "blockParentUntilDone": false,
      "unblockOwner": null,
      "unblockAction": null,
      "originKind": "manual",
      "originId": null,
      "idempotencyKey": null,
      "estimatedSeconds": null,
      "kind": "epic",
      "projectId": null,
      "gateState": null,
      "gateOwner": null,
      "gateRequestedBy": null,
      "gateRequestedAt": null,
      "gateResolvedBy": null,
      "gateResolvedAt": null,
      "gateReleased": false,
      "startedAt": null,
      "blockedTransitionAt": null,
      "completedAt": null,
      "cancelledAt": null,
      "checkoutAgent": null,
      "checkoutAt": null,
      "createdAt": "2026-09-10T00:00:00.000Z",
      "updatedAt": "2026-09-10T00:00:00.000Z",
      "derivedStatus": null,
      "originEvents": []
    }
  },
  {
    "entity": "issue",
    "verb": "renumber",
    "payload": {
      "identifier": "TST-14",
      "originEvents": []
    }
  },
  {
    "entity": "issue",
    "verb": "update",
    "payload": {
      "updatedAt": "2026-09-10T00:00:00.000Z",
      "title": "Child, renamed",
      "priority": "low",
      "labels": "[]",
      "normalizedTitle": "child, renamed",
      "originEvents": []
    }
  },
  {
    "entity": "kind",
    "verb": "create",
    "payload": {
      "id": "research",
      "label": "Research",
      "isBuiltin": false
    }
  },
  {
    "entity": "kind",
    "verb": "delete",
    "payload": {
      "migrateTo": "milestone"
    }
  },
  {
    "entity": "kind",
    "verb": "update",
    "payload": {
      "label": "Experiment"
    }
  },
  {
    "entity": "lease",
    "verb": "create",
    "payload": {
      "fencingToken": 1,
      "holder": "emitter",
      "deviceId": "device-a",
      "serverExpiresAt": "2026-09-10T00:00:00.000Z",
      "acquiredAt": "2026-09-10T00:00:00.000Z"
    }
  },
  {
    "entity": "lease",
    "verb": "delete",
    "payload": {
      "fencingToken": 1,
      "holder": "emitter"
    }
  },
  {
    "entity": "milestone",
    "verb": "create",
    "payload": {
      "members": [
        "00000000-0000-4000-8000-000000000000"
      ],
      "entries": {
        "00000000-0000-4000-8000-000000000001": {
          "addedBy": "past",
          "addedAt": "2026-09-10T00:00:00.000Z",
          "note": null
        }
      },
      "targetDate": null,
      "startDate": "2026-01-01",
      "updatedAt": "2026-09-10T00:00:00.000Z"
    }
  },
  {
    "entity": "milestone",
    "verb": "replace",
    "payload": {
      "members": [
        "00000000-0000-4000-8000-000000000000"
      ],
      "entries": {
        "00000000-0000-4000-8000-000000000001": {
          "addedBy": "emitter",
          "addedAt": "2026-09-10T00:00:00.000Z",
          "note": null
        }
      },
      "updatedAt": "2026-09-10T00:00:00.000Z",
      "collectionBases": {
        "members": null
      }
    }
  },
  {
    "entity": "milestone",
    "verb": "update",
    "payload": {
      "targetDate": "2026-12-01",
      "startDate": null,
      "updatedAt": "2026-09-10T00:00:00.000Z"
    }
  },
  {
    "entity": "project",
    "verb": "create",
    "payload": {
      "slug": "old-project",
      "name": "Old project",
      "kind": "unmanaged",
      "sourceKind": null,
      "source": null,
      "createdAt": "2026-09-10T00:00:00.000Z",
      "updatedAt": "2026-09-10T00:00:00.000Z"
    }
  },
  {
    "entity": "project",
    "verb": "delete",
    "payload": {}
  },
  {
    "entity": "project",
    "verb": "update",
    "payload": {
      "name": "Project, renamed",
      "updatedAt": "2026-09-10T00:00:00.000Z"
    }
  },
  {
    "entity": "queue",
    "verb": "create",
    "payload": {
      "order": [
        "00000000-0000-4000-8000-000000000000"
      ],
      "entries": {
        "00000000-0000-4000-8000-000000000001": {
          "addedBy": "past",
          "addedAt": "2026-09-10T00:00:00.000Z",
          "note": null
        }
      }
    }
  },
  {
    "entity": "queue",
    "verb": "replace",
    "payload": {
      "order": [
        "00000000-0000-4000-8000-000000000000",
        "00000000-0000-4000-8000-000000000000"
      ],
      "entries": {
        "00000000-0000-4000-8000-000000000001": {
          "addedBy": "past",
          "addedAt": "2026-09-10T00:00:00.000Z",
          "note": null
        },
        "00000000-0000-4000-8000-000000000002": {
          "addedBy": "emitter",
          "addedAt": "2026-09-10T00:00:00.000Z",
          "note": null
        }
      }
    }
  },
  {
    "entity": "relation",
    "verb": "create",
    "payload": {
      "blockedBy": [
        "00000000-0000-4000-8000-000000000000"
      ],
      "edges": {
        "00000000-0000-4000-8000-000000000001": {
          "createdBy": "past",
          "createdAt": "2026-09-10T00:00:00.000Z"
        }
      },
      "originEvents": []
    }
  },
  {
    "entity": "relation",
    "verb": "update",
    "payload": {
      "blockedBy": [
        "00000000-0000-4000-8000-000000000000"
      ],
      "edges": {
        "00000000-0000-4000-8000-000000000001": {
          "createdBy": "emitter",
          "createdAt": "2026-09-10T00:00:00.000Z"
        }
      },
      "originEvents": [
        {
          "issueId": "00000000-0000-4000-8000-000000000000",
          "kind": "blockers_changed",
          "at": "2026-09-10T00:00:00.000Z",
          "actor": "emitter",
          "seq": 22,
          "payload": {
            "identifier": "TST-6",
            "blockedBy": [
              "TST-7"
            ],
            "blockedByIds": [
              "00000000-0000-4000-8000-000000000000"
            ]
          }
        }
      ]
    }
  },
  {
    "entity": "setting",
    "verb": "create",
    "payload": {
      "value": "research"
    }
  },
  {
    "entity": "setting",
    "verb": "delete",
    "payload": {}
  },
  {
    "entity": "setting",
    "verb": "update",
    "payload": {
      "value": "strict"
    }
  },
  {
    "entity": "status",
    "verb": "create",
    "payload": {
      "id": "parked",
      "label": "Parked",
      "category": "blocked",
      "isBuiltin": false
    }
  },
  {
    "entity": "status",
    "verb": "delete",
    "payload": {
      "migrateTo": "todo"
    }
  },
  {
    "entity": "status",
    "verb": "update",
    "payload": {
      "label": "Triage"
    }
  },
  {
    "entity": "verdict",
    "verb": "create",
    "payload": {
      "consumerIssueId": "00000000-0000-4000-8000-000000000000",
      "sourceRepositoryId": "00000000-0000-4000-8000-000000000000",
      "sourceIssueId": "00000000-0000-4000-8000-000000000000",
      "sourceIdentifier": "TST-7",
      "kind": "verify",
      "commit": null,
      "digest": null,
      "number": 1,
      "tag": null,
      "evidence": [
        "https://ci.example.com/runs/1"
      ],
      "reason": null,
      "followUpIssueId": null,
      "supersedes": null,
      "actor": "emitter",
      "at": "2026-09-10T00:00:00.000Z",
      "expiresAt": null,
      "assumed": false
    }
  }
];
