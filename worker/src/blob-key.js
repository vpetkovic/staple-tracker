/**
 * Where a repository's file is kept in R2: `repos/<repoId>/blobs/<sha256>`.
 *
 * JavaScript, not TypeScript, so the operator's migration (`scripts/blob-migration.js`), which
 * runs on plain Node, writes to the same key the Worker serves from without a second definition.
 */

/** @param {string} repoId */
export function blobPrefix(repoId) {
  return `repos/${repoId}/blobs/`;
}

/**
 * @param {string} repoId
 * @param {string} sha256
 */
export function blobKey(repoId, sha256) {
  return `${blobPrefix(repoId)}${sha256}`;
}
