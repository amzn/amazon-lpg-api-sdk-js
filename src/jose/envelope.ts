/*
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 *
 * Licensed under the Apache License, Version 2.0 (the "License").
 * You may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
/**
 * The Lending Partner Gateway (LPG) message envelope (Java `LPGMessageHandler` / `TkzMessageHandler`, package
 * `com.amazon.lending.security.impl`), built on `jose`. Internal: partners use the Java message classes and the
 * client, which wrap it.
 * - request: JWS PS256 {kid, typ "lpg-req+jwt", alg} over claims {payload, iat, nbf = iat, exp = iat + 300, jti},
 *   inside a JWE RSA-OAEP-256 (SHA-256, MGF1-SHA-256) / A256GCM {kid, cty "JWT", enc, alg} (Java's member order);
 * - response: JWE RSA-OAEP-256/A256GCM only, decryption key chosen by `kid` (e.g. from a composite provider of the
 *   active key, then the standby key kept during a key rotation); inner JWS RS256 or PS256, verification key chosen
 *   by `kid`; the `payload` claim is returned. Headers and claims are parsed as Nimbus (nimbus-jose-jwt 9.48, the
 *   JOSE library the Java SDK uses) parses them (JWE iff `enc` is present, registered members of their JSON types, no
 *   repeated member, registered claim types, finite numbers); as in Java, the claim values (exp, iat, typ) are not
 *   checked.
 * - TKZ, Java's name for the bank account verification flow (`TkzMessageHandler`), whose service accepts only RS256
 *   (Java: "TKZ only supports RS256"): RS256 JWS {kid, alg} over {payload}. Responses are verified as RS256 or PS256,
 *   as in Java.
 * A payload is signed as Java's UTF-8 bytes of its text (an unpaired surrogate is `?`).
 */
import { randomUUID } from "node:crypto";
import { LPGEncryptionError, LPGSignatureError, Messages } from "../errors/errors.js";
import type { KeyType, SecurityKey, SecurityKeyProvider } from "../keys/keys.js";
import { javaUtf8Text } from "../util/java-text.js";
import { printable } from "../util/printable.js";
import { syntaxCause } from "../wire/json.js";

type Jose = typeof import("jose", { with: { "resolution-mode": "import" } });
let josePromise: Promise<Jose> | undefined;
/**
 * The package's one `jose` loader. jose is ESM-only: it is loaded with import(), never require(), so the CommonJS
 * build works without require(esm) (Lambda nodejs24.x, `--no-experimental-require-module`). A failed load is not
 * kept here: the calls waiting on it get its error, and the next call imports again. That retry helps when jose could
 * not be found or read (installed later); Node itself keeps the error of a module whose evaluation threw.
 * @internal
 */
export const loadJose = (): Promise<Jose> =>
  (josePromise ??= import("jose").catch((e: unknown) => {
    josePromise = undefined; // it still holds this promise: nothing replaces a pending one
    throw e;
  }));

/** @internal */
export const JWE_ALG = "RSA-OAEP-256";
/** @internal */
export const JWE_ENC = "A256GCM";
const JWE_CTY = "JWT";
const JWS_ALG = "PS256";
const JWS_TYP = "lpg-req+jwt";
/** The TKZ service's JWS algorithm (RSASSA-PKCS1-v1_5); requests to LPG itself are PS256. */
const TKZ_ALG = "RS256";
const REQUEST_LIFETIME_SECONDS = 300;
/** Response JWS algorithms, as Java's verifier accepts them (LPGMessageSignerAndVerifier.validateHeader). */
const ACCEPTED_JWS_ALGS = [TKZ_ALG, JWS_ALG];
/** Nimbus `Header.MAX_HEADER_STRING_LENGTH`, in UTF-16 code units (Java `String.length()`). */
const MAX_HEADER_LENGTH = 20_000;

const enc = new TextEncoder();
/** Claims: fatal on invalid UTF-8; a leading BOM is dropped, as Nimbus's JSON reader skips it. */
const claimsUtf8 = new TextDecoder("utf-8", { fatal: true });
/** JWE content: fatal on invalid UTF-8; a leading BOM is kept, as Java's `Payload.toString()` keeps it. */
const contentUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
/** Nimbus decodes a header with `Base64URL.decodeToString()`: invalid UTF-8 becomes U+FFFD. */
const lossyUtf8 = new TextDecoder("utf-8");
/** The SyntaxError message for a number too large for a double (it names no text, so it is kept as the cause). */
const OUT_OF_RANGE = "JSON number out of range";
const isSpace = (c: number) => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;

/**
 * A JSON object as Nimbus reads one (Gson, Google's JSON library, in strict mode, into a Map): a top-level member
 * name may repeat only after a `null` value, and a number must be finite (Gson refuses `1e400`). Throws SyntaxError;
 * undefined for a non-object or a repeat. The member scan runs only on text `JSON.parse` has accepted, so every
 * string it walks is terminated.
 */
function jsonObject(text: string): Record<string, unknown> | undefined {
  const v = JSON.parse(text, (_k, x: unknown) => {
    if (typeof x === "number" && !Number.isFinite(x)) throw new SyntaxError(OUT_OF_RANGE);
    return x;
  }) as unknown;
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const previousNotNull = new Map<string, boolean>();
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 0x7b || c === 0x5b) depth++;
    else if (c === 0x7d || c === 0x5d) depth--;
    else if (c === 0x22) {
      let j = i + 1;
      while (text.charCodeAt(j) !== 0x22) j += text.charCodeAt(j) === 0x5c ? 2 : 1;
      let k = j + 1;
      while (isSpace(text.charCodeAt(k))) k++;
      if (depth === 1 && text.charCodeAt(k) === 0x3a) {
        const name = JSON.parse(text.slice(i, j + 1)) as string;
        if (previousNotNull.get(name)) return undefined;
        k++;
        while (isSpace(text.charCodeAt(k))) k++;
        previousNotNull.set(name, !text.startsWith("null", k));
      }
      i = j;
    }
  }
  return v as Record<string, unknown>;
}

/** A parsed JOSE header: `alg` a string, `kid` a string or undefined (absent or null). */
interface JoseHeader {
  readonly alg: string;
  readonly kid: string | undefined;
  readonly [member: string]: unknown;
}

const str = (v: unknown): v is string => typeof v === "string";
const strList = (v: unknown) => Array.isArray(v) && v.every(str);
/** The members Nimbus's `JWK.parse` needs per key type; a header JWK must also be public (no `d`). */
const JWK_MEMBERS = new Map([
  ["RSA", ["n", "e"]],
  ["EC", ["crv", "x", "y"]],
  ["OKP", ["crv", "x"]],
  ["oct", ["k"]],
]);
const jwk = (v: unknown) => {
  const k = Object(v) as Record<string, unknown>; // a string or a list has no kty
  const needs = str(k.kty) ? JWK_MEMBERS.get(k.kty) : undefined; // a Map: "constructor" is not a key type
  return needs !== undefined && needs.every((m) => str(k[m])) && k.d === undefined;
};
/** The registered members Nimbus 9.48 reads with a JSON type; others (and URI syntax) are not checked. */
const COMMON_MEMBERS: Record<string, (v: unknown) => boolean> = {
  typ: str,
  cty: str,
  crit: strList,
  jku: str,
  jwk,
  x5u: str,
  x5t: str,
  "x5t#S256": str,
  x5c: strList,
};
const JWS_MEMBERS: Record<string, (v: unknown) => boolean> = { ...COMMON_MEMBERS, b64: (v) => typeof v === "boolean" };
const JWE_MEMBERS: Record<string, (v: unknown) => boolean> = {
  ...COMMON_MEMBERS,
  epk: jwk,
  zip: str,
  skid: str,
  apu: str,
  apv: str,
  p2s: str,
  iv: str,
  tag: str,
  p2c: (v) => typeof v === "number",
};
/** Members Nimbus reads with getBoolean / getNumber, which refuse a null value (the others allow it, as absent). */
const NO_NULL = new Set(["b64", "p2c"]);

/** Nimbus: a header with an `enc` member is a JWE header (whatever its value). */
const isJweHeader = (h: Record<string, unknown>) => "enc" in h;

/**
 * A JOSE header as Nimbus parses it: at most 20,000 characters, an object, `alg` a string, `kid` a string or absent,
 * and the registered members of a JWS or JWE header (by {@link isJweHeader}) of their JSON types. Otherwise the rule
 * it breaks, as a SyntaxError that names no header text (the header is not authenticated).
 */
function joseHeader(segment: string): JoseHeader | SyntaxError {
  // Buffer's base64url decoder skips characters outside the alphabet, as Nimbus's Base64URL does.
  const text = lossyUtf8.decode(Buffer.from(segment, "base64url"));
  if (text.length > MAX_HEADER_LENGTH) return new SyntaxError("JOSE header over 20,000 characters");
  let h: Record<string, unknown> | undefined;
  try {
    h = jsonObject(text);
  } catch (e) {
    return e instanceof SyntaxError && e.message === OUT_OF_RANGE ? e : syntaxCause(e);
  }
  if (!h) return new SyntaxError("JOSE header not a JSON object, or a member repeated");
  if (!str(h.alg)) return new SyntaxError("JOSE header alg not a string");
  if (!(h.kid == null || str(h.kid))) return new SyntaxError("JOSE header kid not a string");
  const members = isJweHeader(h) ? JWE_MEMBERS : JWS_MEMBERS;
  for (const [k, ok] of Object.entries(members)) {
    if (h[k] !== undefined && (h[k] === null ? NO_NULL.has(k) : !ok(h[k])))
      return new SyntaxError(`JOSE header ${k} of the wrong type`);
  }
  return { ...h, alg: h.alg, kid: h.kid ?? undefined };
}

/** Nimbus `JWTClaimsSet.parse`: registered claims of the wrong JSON type do not parse (null is allowed). */
function claimsParse(c: Record<string, unknown>): boolean {
  const is = (k: string, ok: (v: unknown) => boolean) => c[k] == null || ok(c[k]);
  const strings = ["iss", "sub", "jti"].every((k) => is(k, str));
  const numbers = ["exp", "nbf", "iat"].every((k) => is(k, (v) => typeof v === "number"));
  const audience = is("aud", (v) => str(v) || (Array.isArray(v) && v.every((x) => x === null || str(x))));
  return strings && numbers && audience;
}

/** Bytes that must be UTF-8 text (JWE content, JWS claims); anything else is an unparseable payload. */
function utf8Text(decoder: { decode(bytes: Uint8Array): string }, bytes: Uint8Array, kid?: string): string {
  try {
    return decoder.decode(bytes);
  } catch (e) {
    throw new LPGEncryptionError(Messages.FAILED_TO_PARSE_PAYLOAD, { cause: e, kid });
  }
}

/** Java's `String.trim()` (Nimbus trims every compact form): every character up to U+0020 at either end. */
function javaTrim(s: string): string {
  let start = 0;
  let end = s.length;
  while (start < end && s.charCodeAt(start) <= 0x20) start++;
  while (end > start && s.charCodeAt(end - 1) <= 0x20) end--;
  return s.slice(start, end);
}

/**
 * A compact JWE (5 segments) or JWS (3) trimmed as Nimbus trims it, and its parsed header; LPGEncryptionError("Failed
 * to parse payload") when it is not a string, has another number of segments, or its header does not parse.
 */
function compactHeader(input: unknown, segments: 3 | 5): { compact: string; header: JoseHeader } {
  if (typeof input !== "string") throw new LPGEncryptionError(Messages.FAILED_TO_PARSE_PAYLOAD);
  const compact = javaTrim(input);
  const parts = compact.split(".");
  const header = parts.length === segments ? joseHeader(parts[0]) : new SyntaxError(`Not ${segments} segments`);
  if (header instanceof SyntaxError) throw new LPGEncryptionError(Messages.FAILED_TO_PARSE_PAYLOAD, { cause: header });
  return { compact, header };
}

/** The cause for a `crit` header member: none is supported (its names are not repeated, as the header is unauthenticated). */
const UNSUPPORTED_CRIT = new Error("Unsupported critical header member");

/** The key `kid` names in `provider`; a failure or no key is `Error(message)` with the cause and the kid. */
async function lookupKey(
  provider: SecurityKeyProvider,
  kid: string | undefined,
  type: KeyType,
  Error: typeof LPGEncryptionError | typeof LPGSignatureError,
  message: string,
): Promise<SecurityKey> {
  let key: SecurityKey | undefined;
  try {
    key = await provider.getKeyById(kid, type);
  } catch (e) {
    throw new Error(message, { cause: e, kid });
  }
  if (!key) throw new Error(message, { kid });
  return key;
}

/** Signs and encrypts one request payload (the JSON text). @internal */
export async function signAndEncrypt(
  payload: string,
  signingKey: SecurityKey,
  encryptionKey: SecurityKey,
  nowMs: number = Date.now(),
): Promise<string> {
  return encryptJws(await signPs256(payload, signingKey, nowMs), encryptionKey);
}

/** The request JWS alone (Java LPGMessageSignerAndVerifier.signWithPsa): PS256 over the claims, compact form. @internal */
export async function signPs256(payload: string, signingKey: SecurityKey, nowMs: number = Date.now()): Promise<string> {
  const iat = Math.floor(nowMs / 1000);
  const claims = {
    payload: javaUtf8Text(payload),
    iat,
    nbf: iat,
    exp: iat + REQUEST_LIFETIME_SECONDS,
    jti: randomUUID(),
  };
  return signCompact(
    claims,
    { kid: signingKey.keyId, typ: JWS_TYP, alg: JWS_ALG },
    signingKey,
    Messages.FAILED_TO_SIGN,
  );
}

/** A compact JWS of `claims` (JSON) with `header`; a failure is LPGSignatureError(`message`) with the cause. */
async function signCompact(
  claims: object,
  header: { kid: string; alg: string; typ?: string },
  signingKey: SecurityKey,
  message: string,
): Promise<string> {
  const { CompactSign } = await loadJose();
  try {
    return await new CompactSign(enc.encode(JSON.stringify(claims))).setProtectedHeader(header).sign(signingKey.key);
  } catch (e) {
    throw new LPGSignatureError(message, { cause: e, kid: signingKey.keyId });
  }
}

/**
 * A JWE (RSA-OAEP-256/A256GCM, cty JWT, kid of `encryptionKey`) around a JWS (Java LPGMessageEncrypter.encrypt).
 * @internal
 */
export async function encryptJws(jws: string, encryptionKey: SecurityKey): Promise<string> {
  const { CompactEncrypt } = await loadJose();
  try {
    return await new CompactEncrypt(enc.encode(jws))
      .setProtectedHeader({ kid: encryptionKey.keyId, cty: JWE_CTY, enc: JWE_ENC, alg: JWE_ALG })
      .encrypt(encryptionKey.key);
  } catch (e) {
    throw new LPGEncryptionError(Messages.FAILED_TO_ENCRYPT, { cause: e, kid: encryptionKey.keyId });
  }
}

/**
 * Decrypts a response JWE (key by kid from `decryption`) and returns its content, the inner JWS compact string
 * (Java LPGMessageDecrypter.decrypt).
 * @internal
 */
export async function decryptJwe(envelope: string, decryption: SecurityKeyProvider): Promise<string> {
  const { compact, header } = compactHeader(envelope, 5);
  // Nimbus: a header without `enc` is not a JWE header, and a JWE `alg` of "none" does not parse (Java: a
  // NullPointerException and an IllegalArgumentException; here the SDK error).
  if (!isJweHeader(header) || header.alg === "none" || !str(header.enc)) {
    throw new LPGEncryptionError(Messages.FAILED_TO_PARSE_PAYLOAD, {
      cause: new SyntaxError("JOSE header not a JWE header"),
    });
  }
  // The header is not authenticated: its text is escaped before it goes into a message.
  if (header.alg !== JWE_ALG) throw new LPGEncryptionError(Messages.INVALID_JWE_ALGORITHM + printable(header.alg));
  if (header.enc !== JWE_ENC) throw new LPGEncryptionError(Messages.INVALID_ENCRYPTION_METHOD + printable(header.enc));
  const kid = header.kid;
  const key = await lookupKey(decryption, kid, "private", LPGEncryptionError, Messages.FAILED_TO_GET_ENCRYPTION_KEY);
  if (header.crit !== undefined && header.crit !== null)
    throw new LPGEncryptionError(Messages.FAILED_TO_DECRYPT, { kid, cause: UNSUPPORTED_CRIT });
  const { compactDecrypt } = await loadJose();
  let plaintext: Uint8Array;
  try {
    ({ plaintext } = await compactDecrypt(compact, key.key, {
      keyManagementAlgorithms: [JWE_ALG],
      contentEncryptionAlgorithms: [JWE_ENC],
    }));
  } catch (e) {
    throw new LPGEncryptionError(Messages.FAILED_TO_DECRYPT, { cause: e, kid });
  }
  return utf8Text(contentUtf8, plaintext, kid);
}

/**
 * Verifies a JWS: RS256 or PS256 only, key by kid from `verification` (Java LPGMessageSignerAndVerifier.verify).
 * The compact form is trimmed as Nimbus trims it. Returns the JWS payload bytes (the claims), not parsed.
 * @internal
 */
export async function verifyJws(jws: string, verification: SecurityKeyProvider): Promise<Uint8Array> {
  const { compact, header } = compactHeader(jws, 3);
  if (header.alg === "none" || isJweHeader(header)) {
    // Java: the JWE content is not a signed JWT (toSignedJWT() is null and the SDK throws a NullPointerException).
    throw new LPGEncryptionError(Messages.FAILED_TO_PARSE_PAYLOAD, {
      cause: new SyntaxError("JOSE header not a JWS header"),
    });
  }
  const alg = header.alg;
  if (!ACCEPTED_JWS_ALGS.includes(alg)) throw new LPGSignatureError(Messages.INVALID_JWS_ALGORITHM + printable(alg));
  const kid = header.kid;
  const key = await lookupKey(verification, kid, "public", LPGSignatureError, Messages.FAILED_TO_GET_VERIFICATION_KEY);
  // An unencoded payload (RFC 7797 `b64: false`) fails as in Java (Nimbus does not verify it) after the key lookup;
  // jose would verify it, so it is refused here.
  if (header.b64 === false)
    throw new LPGSignatureError(Messages.FAILED_TO_VERIFY, { kid, cause: new Error("Unencoded payload (b64: false)") });
  // Nimbus's verifier refuses a critical member it does not know (and every one but b64, handled above, is unknown);
  // jose's own error would quote the unauthenticated member names. An empty or null crit goes to jose (refused).
  if (Array.isArray(header.crit) && header.crit.some((c) => c !== "b64"))
    throw new LPGSignatureError(Messages.FAILED_TO_VERIFY, { kid, cause: UNSUPPORTED_CRIT });
  const { compactVerify } = await loadJose();
  try {
    return (await compactVerify(compact, key.key, { algorithms: [alg] })).payload;
  } catch (e) {
    throw new LPGSignatureError(Messages.FAILED_TO_VERIFY, { cause: e, kid });
  }
}

/**
 * The `payload` claim of verified JWS claims bytes (Java LPGMessageHandler.decryptAndVerify, after verifying).
 * @internal
 */
export function claimsPayload(payloadBytes: Uint8Array): string {
  const text = utf8Text(claimsUtf8, payloadBytes);
  let claims: Record<string, unknown> | undefined;
  try {
    claims = jsonObject(text);
  } catch (e) {
    throw new LPGEncryptionError(Messages.FAILED_TO_PARSE_PAYLOAD, { cause: syntaxCause(e) });
  }
  if (!claims || !claimsParse(claims)) throw new LPGEncryptionError(Messages.FAILED_TO_PARSE_PAYLOAD);
  const payload = claims.payload;
  if (typeof payload !== "string") throw new LPGEncryptionError(Messages.FAILED_TO_RETRIEVE_PAYLOAD);
  return payload;
}

/** Opens a response envelope: decrypt, verify, return the `payload` claim (the response JSON text). @internal */
export async function decryptAndVerify(
  envelope: string,
  decryption: SecurityKeyProvider,
  verification: SecurityKeyProvider,
): Promise<string> {
  return claimsPayload(await verifyJws(await decryptJwe(envelope, decryption), verification));
}

/**
 * TKZ: the RS256 JWS {kid, alg} over {payload} (Java LPGMessageSignerAndVerifier.sign, which Java's interface calls
 * the legacy RSA signature), with the key the caller gives. RS256 is the only algorithm the TKZ bank account
 * verification flow accepts, and what the Java SDK sends. A signing failure has Java's `sign` message
 * (Messages.FAILED_TO_SIGN_LEGACY).
 * @internal
 */
export async function tkzSign(payload: string, signingKey: SecurityKey): Promise<string> {
  return signCompact(
    { payload: javaUtf8Text(payload) },
    { kid: signingKey.keyId, alg: TKZ_ALG },
    signingKey,
    Messages.FAILED_TO_SIGN_LEGACY,
  );
}

/** TKZ: {@link tkzSign} with `signingKey`, then a JWE (cty JWT) to `encryptionKey`. @internal */
export async function tkzSignAndEncrypt(
  payload: string,
  signingKey: SecurityKey,
  encryptionKey: SecurityKey,
): Promise<string> {
  return encryptJws(await tkzSign(payload, signingKey), encryptionKey);
}
