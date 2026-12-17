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
 * RSA key providers (Java `SecurityKeyProvider` and friends). Keys are PKCS#8 RSA private keys and SPKI RSA public
 * keys, as Base64 DER with or without PEM armour (as in Java, the armour strings are removed wherever they appear and
 * the rest must be Base64). A provider refuses key text over 8192 bytes (Java's UTF-8) before parsing. When no key ID
 * is configured, the key ID is the uppercase hex MD5 of the PEM text.
 */
import { createHash, createPrivateKey, createPublicKey, type KeyObject } from "node:crypto";
import { open } from "node:fs/promises";
import { LPGKeyError, Messages } from "../errors/errors.js";
import { javaUtf8Bytes } from "../util/java-text.js";
import { nonNull } from "../util/non-null.js";
import { printable } from "../util/printable.js";
import { decodeBase64Java } from "../security/base64.js";

/** `public` = an SPKI RSA public key; `private` = a PKCS#8 RSA private key. */
export type KeyType = "public" | "private";

export interface SecurityKey {
  readonly keyId: string;
  readonly type: KeyType;
  readonly key: KeyObject;
}

/**
 * Looks keys up by key ID. A null or undefined `keyId` means "no key ID" (no `kid` header in a message, or no default
 * configured). Return undefined when this provider does not hold the key; throw only for a real failure (an unreadable
 * file, a key that does not parse). {@link CompositeSecurityKeyProvider} is the exception: as in Java, it throws "Key
 * not found" instead, so a caller handles both.
 */
export interface SecurityKeyProvider {
  getKeyById(keyId: string | null | undefined, type: KeyType): Promise<SecurityKey | undefined>;
}

const MAX_KEY_SIZE_BYTES = 8192;
/** Java KeyUtil's armour strings (Java SDK 1.0.0, KeyUtil.getKeyById, KeyUtil.java:44-60). */
const ARMOUR = {
  public: ["-----BEGIN PUBLIC KEY-----", "-----END PUBLIC KEY-----"],
  private: [
    "-----BEGIN PRIVATE KEY-----",
    "-----BEGIN RSA PRIVATE KEY-----",
    "-----END PRIVATE KEY-----",
    "-----END RSA PRIVATE KEY-----",
  ],
} as const;
const PKCS1_BEGIN = ARMOUR.private[1];

/**
 * Uppercase hex MD5 of the PEM text's Java UTF-8 bytes (an unpaired surrogate is `?`), armour and line breaks
 * included, or of the bytes given: the default key ID (Java `KeyUtil.getMd5Checksum(keyContent.getBytes(UTF_8))`).
 */
export function defaultKeyId(pem: string | Uint8Array): string {
  return createHash("md5")
    .update(typeof pem === "string" ? javaUtf8Bytes(pem) : pem)
    .digest("hex")
    .toUpperCase();
}

/** Java KeyUtil's type check: `public` or `private`, else LPGKeyError("Unknown type: …"). @internal */
export function keyType(type: unknown): KeyType {
  if (type !== "public" && type !== "private") throw new LPGKeyError(`Unknown type: ${printable(String(type))}`);
  return type;
}

/**
 * Parses PEM text as Java KeyUtil does: armour stripped, whitespace (Java `\s`) removed, Base64 (Java's basic
 * decoder), then DER.
 * @internal
 */
export function parseKey(pem: string, type: KeyType): KeyObject {
  keyType(type);
  const other = type === "public" ? "private" : "public";
  if (ARMOUR[other].some((a) => a.includes("BEGIN") && pem.includes(a))) {
    throw new LPGKeyError(`Invalid key: a ${other} key PEM where a ${type} key is expected`);
  }
  let body = pem;
  for (const a of ARMOUR[type]) body = body.split(a).join("");
  body = body.replace(/[ \t\n\v\f\r]/g, "");
  const der = decodeBase64Java(body);
  if (der === undefined) throw new LPGKeyError("Invalid key: not Base64");
  const pkcs1 = pem.includes(PKCS1_BEGIN) ? " (PKCS#1: convert it with `openssl pkcs8 -topk8 -nocrypt`)" : "";
  return derKey(der, type, pkcs1);
}

/**
 * An RSA key from DER bytes: SPKI for `public`, PKCS#8 for `private` (Java `KeyUtil.generatePublicKey` /
 * `generatePrivateKey`). `hint` is appended to the message when the bytes do not parse.
 * @internal
 */
export function derKey(der: Uint8Array, type: KeyType, hint = ""): KeyObject {
  let key: KeyObject;
  // A view, not a copy: the key bytes stay out of Node's Buffer pool (see javaUtf8Bytes).
  const input = { key: Buffer.from(der.buffer, der.byteOffset, der.byteLength), format: "der" } as const;
  try {
    key =
      type === "public" ? createPublicKey({ ...input, type: "spki" }) : createPrivateKey({ ...input, type: "pkcs8" });
  } catch (e) {
    throw new LPGKeyError(`Invalid key: not ${type === "public" ? "an SPKI public" : "a PKCS#8 private"} key${hint}`, {
      cause: e,
    });
  }
  return rsaKey(key);
}

/**
 * The key itself when it is an RSA key (and, when `type` is given, a key of that type), else LPGKeyError.
 * @internal
 */
export function rsaKey(key: KeyObject, type?: KeyType): KeyObject {
  if (key.asymmetricKeyType !== "rsa") throw new LPGKeyError("Invalid key: not an RSA key");
  if (type !== undefined && key.type !== type)
    throw new LPGKeyError(`Invalid key: a ${key.type} key where a ${type} key is expected`);
  return key;
}

/** {@link parseKey}, refused first when the text's Java UTF-8 bytes are over 8192 (Java StringSecurityKeyProvider). @internal */
export function parseKeyText(pem: string, type: KeyType): KeyObject {
  if (javaUtf8Bytes(pem).length > MAX_KEY_SIZE_BYTES) throw new LPGKeyError(Messages.KEY_TOO_LARGE);
  return parseKey(pem, type);
}

/** Java's "Key not found" message; the key ID has control characters escaped. */
function keyNotFound(keyId: string | null | undefined, role?: string): string {
  return `Key not found for keyId: ${keyId == null ? "null" : printable(String(keyId))}${role === undefined ? "" : ` (${role})`}`;
}

/**
 * Java's lookup rule for a provider of one PEM key configured for `expected` (Java SDK 1.0.0,
 * StringSecurityKeyProvider.getKeyById, StringSecurityKeyProvider.java:57-65):
 * undefined for another key ID (null: no key ID), else the key `read` gives, with the key ID `expected`, else
 * `keyId`, else the PEM text's {@link defaultKeyId}.
 */
async function lookUp(
  expected: string | undefined,
  keyId: string | null | undefined,
  type: KeyType,
  read: () => Promise<{ pem: string; key: KeyObject }>,
): Promise<SecurityKey | undefined> {
  nonNull(type, "type");
  if (expected !== undefined && keyId != null && keyId !== expected) return undefined;
  const { pem, key } = await read();
  return { keyId: expected ?? keyId ?? defaultKeyId(pem), type, key };
}

/**
 * A key held as PEM text. With `expectedKeyId`, it answers only for that key ID (or for no key ID); without it
 * (or with null, as in Java), it answers for any key ID. The text cannot change, so each type is parsed once.
 */
export class StringSecurityKeyProvider implements SecurityKeyProvider {
  readonly #pem: string;
  readonly #expectedKeyId: string | undefined;
  readonly #parsed = new Map<KeyType, KeyObject>();

  constructor(pem: string, expectedKeyId?: string | null) {
    this.#pem = pem;
    this.#expectedKeyId = expectedKeyId ?? undefined;
  }

  async getKeyById(keyId: string | null | undefined, type: KeyType): Promise<SecurityKey | undefined> {
    return lookUp(this.#expectedKeyId, keyId, type, async () => {
      let key = this.#parsed.get(type);
      if (!key) {
        key = parseKeyText(this.#pem, type);
        this.#parsed.set(type, key);
      }
      return { pem: this.#pem, key };
    });
  }
}

/**
 * A key read from a PEM file on every lookup, so a replaced file takes effect without a restart, as in Java. Replace
 * the file atomically (write a new file, then rename it), or a lookup may read a half-written key. Each lookup reads
 * and parses the file; for a key that never changes, read it once into a {@link StringSecurityKeyProvider}. From plain
 * JavaScript, a file URL or a Buffer path works too (`fs.open` takes them); the size error shows it with `String()`.
 */
export class FileSecurityKeyProvider implements SecurityKeyProvider {
  readonly #path: string;
  readonly #expectedKeyId: string | undefined;

  constructor(path: string, expectedKeyId?: string | null) {
    this.#path = path;
    this.#expectedKeyId = expectedKeyId ?? undefined;
  }

  async getKeyById(keyId: string | null | undefined, type: KeyType): Promise<SecurityKey | undefined> {
    return lookUp(this.#expectedKeyId, keyId, type, async () => {
      const pem = await readBounded(this.#path);
      return { pem, key: parseKey(pem, type) };
    });
  }
}

/**
 * Reads a key file as a stream of at most 8193 bytes (so a growing file or a device such as `/dev/zero` cannot make
 * it read more), and refuses it when it holds more than 8192 (Java's message, with the path's control characters
 * escaped).
 */
async function readBounded(path: string): Promise<string> {
  const fh = await open(path, "r");
  try {
    const buf = Buffer.alloc(MAX_KEY_SIZE_BYTES + 1);
    let n = 0;
    while (n < buf.length) {
      const { bytesRead } = await fh.read(buf, n, buf.length - n, null);
      if (bytesRead === 0) break;
      n += bytesRead;
    }
    if (n > MAX_KEY_SIZE_BYTES)
      throw new LPGKeyError(`File ${printable(String(path))} exceeds maximum allowed file size`);
    return buf.subarray(0, n).toString("utf8");
  } finally {
    await fh.close();
  }
}

/**
 * Tries each provider in order (skipping null and undefined ones); the first key found wins. A provider that throws is
 * skipped, as in Java: the lookup moves on to the next provider whether that provider had no such key or failed (for
 * example, could not read its key file), and the failure is not reported when a later provider has the key. So with
 * the providers `[active, standby]` of a key rotation and a lookup without a key ID, an unreadable active key file
 * silently gives the standby key. When no provider has the key, it throws LPGKeyError "Key not found for keyId: …",
 * whose `cause` is an AggregateError of the skipped providers' errors (no `cause` when none threw).
 */
export class CompositeSecurityKeyProvider implements SecurityKeyProvider {
  readonly #providers: readonly (SecurityKeyProvider | undefined | null)[];

  constructor(providers: readonly (SecurityKeyProvider | undefined | null)[]) {
    this.#providers = [...nonNull(providers, "providers")];
  }

  async getKeyById(keyId: string | null | undefined, type: KeyType): Promise<SecurityKey> {
    keyType(nonNull(type, "type")); // an unknown type is that error, not "Key not found"
    const failures: unknown[] = [];
    for (const p of this.#providers) {
      if (!p) continue;
      try {
        const k = await p.getKeyById(keyId ?? undefined, type);
        if (k) return k;
      } catch (e) {
        failures.push(e);
      }
    }
    const cause = failures.length ? { cause: new AggregateError(failures) } : {};
    throw new LPGKeyError(keyNotFound(keyId), { kid: keyId ?? undefined, ...cause });
  }
}

/**
 * Gets a key or throws {@link LPGKeyError} with `role` (what the key is for) appended to the message; other errors from
 * the provider propagate unchanged.
 * @internal
 */
export async function requireKey(
  provider: SecurityKeyProvider,
  keyId: string | undefined,
  type: KeyType,
  role: string,
): Promise<SecurityKey> {
  let k: SecurityKey | undefined;
  try {
    k = await provider.getKeyById(keyId, type);
  } catch (e) {
    throw e instanceof LPGKeyError ? new LPGKeyError(`${e.message} (${role})`, { cause: e, kid: keyId }) : e;
  }
  if (!k) throw new LPGKeyError(keyNotFound(keyId, role), { kid: keyId });
  return k;
}
