/**
 * What the sync core needs from the platform it runs on.
 *
 * The core (every module that handles a request) depends on these interfaces and on nothing
 * that belongs to one platform. An entry supplies the implementations: `index.ts` for
 * Cloudflare (D1, R2, Workers rate limiting), `node.ts` for a self-hosted server.
 */

/** A row as the core reads it: a plain object, NULL as `null`, a BLOB as `number[]`. */
export type SqlRow = Record<string, unknown>;

export interface SqlResult<T = unknown> {
  results: T[];
  meta: {
    /** Rows the statement inserted, updated or deleted. 0 for a read. */
    changes: number;
  };
}

/** A prepared statement. `bind` answers a new handle, so one statement can be bound many times. */
export interface SqlStatement {
  bind(...values: unknown[]): SqlStatement;
  /** The first row, or `null` when there is none. Never `undefined`. */
  first<T = SqlRow>(): Promise<T | null>;
  all<T = SqlRow>(): Promise<SqlResult<T>>;
  run<T = SqlRow>(): Promise<SqlResult<T>>;
}

/**
 * The part of D1's client API the core uses. `D1Database` satisfies it as it is, so Cloudflare
 * needs no wrapper and every query call site reads the same on both platforms.
 */
export interface SqlDatabase {
  prepare(query: string): SqlStatement;
  /** One transaction: every statement applies, in order, or none does. */
  batch<T = SqlRow>(statements: SqlStatement[]): Promise<SqlResult<T>[]>;
}

/** The bytes given to `BlobStore.put` are not the ones their SHA-256 or size names. Nothing was stored. */
export class BlobHashMismatchError extends Error {
  override readonly name = "BlobHashMismatchError";
  constructor() {
    super("the bytes do not match the SHA-256 they were named by");
  }
}

export interface StoredBlob {
  body: ReadableStream<Uint8Array>;
  size: number;
}

/** Attachment bytes, one immutable object per key (`blob-key.ts` builds the keys). */
export interface BlobStore {
  /**
   * Store the bytes, or throw `BlobHashMismatchError` and store nothing. The same bytes put
   * again are harmless.
   */
  put(
    key: string,
    body: ReadableStream<Uint8Array> | Uint8Array,
    expected: { sha256: string; size: number },
  ): Promise<void>;
  get(key: string): Promise<StoredBlob | null>;
  /**
   * Delete what is under a prefix, at most `maxRounds` listings of it. True when none is left;
   * false when the caller must ask again.
   */
  deletePrefix(prefix: string, options: { maxRounds: number }): Promise<boolean>;
}

/** What only the platform knows about the caller of one request. */
export interface RequestContext {
  /** The caller's address, for the pre-credential rate limit. `null` when it is unknown. */
  clientIp: string | null;
  /** The request came over TLS, or from this machine. Never decided from the `Host` header. */
  secureTransport: boolean;
}
