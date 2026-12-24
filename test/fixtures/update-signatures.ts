import { execFileSync } from "node:child_process";
import { X509Certificate, createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const bytes = Buffer.from("verified package bytes");
export const integrity = "sha512-" + createHash("sha512").update(bytes).digest("base64");
export const version = "1.2.0";
export const workflow = "https://github.com/vpetkovic/staple-tracker/.github/workflows/release.yml@refs/";
export const predicateType = "https://slsa.dev/provenance/v1";

export function npmSigner(keyid: string) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const key = publicKey.export({ format: "der", type: "spki" }).toString("base64");
  return {
    key: { keyid, key, keytype: "ecdsa-sha2-nistp256", expires: null },
    signature(v: string = version, hash = integrity) {
      const message = Buffer.from("staple-cli@" + v + ":" + hash);
      return { keyid, sig: sign("sha256", message, privateKey).toString("base64") };
    },
  };
}

export function testAuthority() {
  const dir = mkdtempSync(join(tmpdir(), "update-certs-"));
  const openssl = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
  const ec = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"];
  openssl("req", "-new", "-x509", ...ec, "-keyout", "ca.key", "-out", "ca.pem", "-days", "3",
    "-subj", "/CN=Test CA", "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign");
  const root = new X509Certificate(readFileSync(join(dir, "ca.pem")));
  return {
    root, close: () => rmSync(dir, { recursive: true, force: true }),
    attestation(options: { version?: string; san?: string; digest?: string; algorithm?: "sha512" | "sha256"; chain?: boolean } = {}) {
      const v = options.version ?? version;
      const san = options.san ?? workflow + "tags/v" + v;
      openssl("req", "-new", ...ec, "-keyout", "leaf.key", "-out", "leaf.csr", "-subj", "/CN=Test leaf");
      writeFileSync(join(dir, "extensions"), "basicConstraints=critical,CA:FALSE\nkeyUsage=digitalSignature\nsubjectAltName=URI:" + san + "\n");
      openssl("x509", "-req", "-in", "leaf.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial",
        "-days", "1", "-outform", "DER", "-out", "leaf.der", "-extfile", "extensions");
      const certificate = { rawBytes: readFileSync(join(dir, "leaf.der")).toString("base64") };
      const algorithm = options.algorithm ?? "sha512";
      const digest = { [algorithm]: options.digest ?? createHash(algorithm).update(bytes).digest("hex") };
      const payload = Buffer.from(JSON.stringify({
        _type: "https://in-toto.io/Statement/v1", predicateType, predicate: {},
        subject: [{ name: "pkg:npm/staple-cli@" + v, digest }],
      }));
      const type = "application/vnd.in-toto+json";
      const pae = Buffer.concat([Buffer.from(["DSSEv1", type.length, type, payload.length, ""].join(" ")), payload]);
      const sig = sign("sha256", pae, readFileSync(join(dir, "leaf.key"))).toString("base64");
      return {
        predicateType,
        bundle: {
          dsseEnvelope: { payloadType: type, payload: payload.toString("base64"), signatures: [{ sig }] },
          verificationMaterial: options.chain ? { x509CertificateChain: { certificates: [certificate, { rawBytes: root.raw.toString("base64") }] } } : { certificate },
        },
      };
    },
  };
}
