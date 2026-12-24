import { X509Certificate, createHash, verify } from "node:crypto";
import { z } from "zod";
import { StapleError } from "../types.js";
import { FULCIO_INTERMEDIATE, FULCIO_ROOT, REKOR_KEY } from "./fulcio-roots.js";
import { assertRegistryUrl, registryJson, registryRequest, type RegistryOptions } from "./http.js";
import { assertReleaseVersion, type RegistryRelease } from "./registry.js";

export interface VerificationOptions extends RegistryOptions {
  release: RegistryRelease;
  /** Test CAs are accepted only with a loopback fixture. */
  trustedRoots?: readonly X509Certificate[];
}

const PREDICATE = "https://slsa.dev/provenance/v1";
const TYPE = "application/vnd.in-toto+json";
const WORKFLOW = "https://github.com/vpetkovic/staple-tracker/.github/workflows/release.yml@refs/";
const certificate = z.object({ rawBytes: z.string() });
const attestationList = z.object({
  attestations: z.array(z.object({ predicateType: z.string(), bundle: z.unknown() })),
});
const envelopeBundle = z.object({
  dsseEnvelope: z.object({
    payloadType: z.string(), payload: z.string(),
    signatures: z.array(z.object({ sig: z.string() })).length(1),
  }),
  verificationMaterial: z.object({
    certificate: certificate.optional(),
    x509CertificateChain: z.object({ certificates: z.array(certificate).min(1).max(3) }).optional(),
    tlogEntries: z.array(z.unknown()).optional(),
  }),
});
const statement = z.object({
  _type: z.enum(["https://in-toto.io/Statement/v1", "https://in-toto.io/Statement/v0.1"]),
  predicateType: z.literal(PREDICATE),
  subject: z.array(z.object({
    name: z.string(), digest: z.object({ sha512: z.string().optional(), sha256: z.string().optional() }),
  })),
});
const timestamp = z.object({
  canonicalizedBody: z.string(), integratedTime: z.coerce.number().int(), logIndex: z.coerce.number().int(),
  inclusionPromise: z.object({ signedEntryTimestamp: z.string() }),
});

function invalid(message: string): never {
  throw new StapleError("validation", message);
}

function decode(data: string): Buffer {
  const decoded = Buffer.from(data, "base64");
  if (!decoded.length || decoded.toString("base64") !== data) invalid("Invalid base64 in SLSA attestation.");
  return decoded;
}

// Fulcio leaves last minutes. For historical releases accept only a timestamp signed
// by the pinned log and bound to this exact DSSE signature and payload.
function loggedDuringValidity(raw: unknown, leaf: X509Certificate, payload: Buffer, sig: string): boolean {
  try {
    const { canonicalizedBody: body, integratedTime, logIndex, inclusionPromise } = timestamp.parse(raw);
    const at = integratedTime * 1000;
    if (at < Date.parse(leaf.validFrom) || at > Date.parse(leaf.validTo) || at > Date.now()) return false;
    const key = decode(REKOR_KEY);
    const logID = createHash("sha256").update(key).digest("hex");
    const message = JSON.stringify({ body, integratedTime, logID, logIndex });
    if (!verify("sha256", Buffer.from(message), { key, type: "spki", format: "der" }, decode(inclusionPromise.signedEntryTimestamp))) return false;
    const entry = JSON.parse(decode(body).toString("utf8"));
    return entry.kind === "dsse" && entry.spec.signatures.length === 1 && entry.spec.signatures[0].signature === sig &&
      entry.spec.payloadHash.algorithm === "sha256" && entry.spec.payloadHash.value === createHash("sha256").update(payload).digest("hex");
  } catch {
    return false;
  }
}

function signedBy(child: X509Certificate, issuer: X509Certificate): boolean {
  return issuer.ca && child.checkIssued(issuer) && child.verify(issuer.publicKey) &&
    Date.parse(child.validFrom) >= Date.parse(issuer.validFrom) && Date.parse(child.validTo) <= Date.parse(issuer.validTo);
}

function trustedLeaf(
  material: z.infer<typeof envelopeBundle>["verificationMaterial"],
  options: VerificationOptions, payload: Buffer, sig: string,
): X509Certificate {
  const supplied = material.x509CertificateChain?.certificates ?? (material.certificate ? [material.certificate] : []);
  let chain: X509Certificate[];
  try {
    chain = supplied.map(c => new X509Certificate(decode(c.rawBytes)));
  } catch {
    invalid("Invalid X.509 certificate in SLSA attestation.");
  }
  const [leaf, issuer, top] = chain;
  if (!leaf || leaf.ca || leaf.publicKey.asymmetricKeyType !== "ec" || Date.parse(leaf.validFrom) > Date.now()) {
    invalid("Missing or invalid Fulcio signing certificate.");
  }
  const testRoots = options.loopbackRegistry ? options.trustedRoots : undefined;
  const roots = testRoots ?? [new X509Certificate(FULCIO_ROOT)];
  const intermediate = issuer ?? (testRoots ? undefined : new X509Certificate(FULCIO_INTERMEDIATE));
  const trusted = roots.some(root => {
    if (top && top.fingerprint256 !== root.fingerprint256) return false;
    if (!intermediate || intermediate.fingerprint256 === root.fingerprint256) return !top && signedBy(leaf, root);
    return signedBy(leaf, intermediate) && signedBy(intermediate, root);
  });
  if (!trusted) invalid("Signing certificate does not chain to a trusted Fulcio root.");
  if (Date.parse(leaf.validTo) < Date.now() && !material.tlogEntries?.some(e => loggedDuringValidity(e, leaf, payload, sig))) {
    invalid("Expired Fulcio certificate without a verified signing time.");
  }
  const ref = options.release.channel === "stable" ? "tags/v" + options.release.version : "heads/master";
  if (leaf.subjectAltName !== "URI:" + WORKFLOW + ref) invalid("Fulcio certificate workflow or ref does not match this release.");
  return leaf;
}

export async function verifyProvenance(options: VerificationOptions, origin: string, digests: { sha512: string; sha256: string }) {
  const { version, channel, dist } = options.release;
  assertReleaseVersion(version, channel);
  const path = "/-/npm/v1/attestations/staple-cli@" + version;
  if (!dist.attestations?.url) invalid("Missing SLSA provenance attestation URL.");
  assertRegistryUrl(origin, path, dist.attestations.url);
  const response = await registryRequest(options, origin, path);
  const list = attestationList.safeParse(await registryJson(response));
  const entry = list.success && list.data.attestations.find(a => a.predicateType === PREDICATE);
  if (!entry) invalid("Missing SLSA v1 provenance attestation.");
  const parsed = envelopeBundle.safeParse(entry.bundle);
  if (!parsed.success) invalid("Invalid SLSA DSSE envelope or verification material.");
  const { dsseEnvelope: envelope, verificationMaterial } = parsed.data;
  if (envelope.payloadType !== TYPE) invalid("Invalid DSSE payload type.");
  const payload = decode(envelope.payload);
  let raw: unknown;
  try {
    raw = JSON.parse(payload.toString("utf8"));
  } catch {
    invalid("Invalid in-toto statement JSON.");
  }
  const decoded = statement.safeParse(raw);
  if (!decoded.success) invalid("Invalid in-toto statement or SLSA predicate.");
  const subject = decoded.data.subject.find(s => s.name === "pkg:npm/staple-cli@" + version);
  const digest = subject?.digest;
  if (!digest || (!digest.sha512 && !digest.sha256) ||
      (digest.sha512 !== undefined && digest.sha512 !== digests.sha512) ||
      (digest.sha256 !== undefined && digest.sha256 !== digests.sha256)) {
    invalid("SLSA subject or digest does not match the downloaded staple-cli tarball.");
  }
  const sig = envelope.signatures[0]!.sig;
  const leaf = trustedLeaf(verificationMaterial, options, payload, sig);
  const prefix = Buffer.from(`DSSEv1 ${Buffer.byteLength(TYPE)} ${TYPE} ${payload.length} `);
  if (!verify("sha256", Buffer.concat([prefix, payload]), leaf.publicKey, decode(sig))) invalid("Invalid DSSE signature.");
}
