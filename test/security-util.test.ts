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
 * Java KeyUtil and HashUtils as partners call them (src/security/util.ts). Java expectations: test/vectors/keys.json
 * (recorded from the Java SDK's KeyUtil: key IDs and keys of the public test keys, MD5 checksums) and
 * test/vectors/hash.json (the Java hashes that test/hash.test.ts pins for hash.ts, here through HashUtils, which
 * delegates to it). Ports the argument and round-trip cases of Java's KeyUtilTest and HashUtilsTest.
 */
import { createHash, createHmac, type KeyObject } from "node:crypto";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { LPGKeyError } from "../src/errors/errors.js";
import { defaultKeyId } from "../src/keys/keys.js";
import { HashUtils, KeyUtil, secretKeyBytes } from "../src/security/util.js";
import { anyArg, notNull } from "./setup/assert.js";
import { ecPair, JAVA_KEYS, KEYS, rsaPair } from "./setup/keys.js";
import { readVectors } from "./setup/vectors.js";

const HASH = readVectors<{
  hmac: { keyHex: string; data: string; hex: string; base64: string }[];
  sha256: { data: string; sha256Hex: string; hexEncode: string }[];
}>("hash.json");
const b64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
const spki = (k: KeyObject) => k.export({ type: "spki", format: "der" }).toString("base64");
/** A fresh array: it owns its whole buffer, so it is not a view into a pool or another result. */
const ownsBuffer = (u: Uint8Array) => [
  Object.getPrototypeOf(u) === Uint8Array.prototype,
  u.byteOffset,
  u.buffer.byteLength === u.byteLength,
];
const RSA = rsaPair();

describe("KeyUtil", () => {
  it.each(JAVA_KEYS.map((k) => [k.name, k] as const))("%s: as Java", (_, k) => {
    if ("error" in k.java) {
      expect(() => KeyUtil.getKeyById(null, k.publicPem, "public")).toThrow(new LPGKeyError(k.ts!.message));
      return;
    }
    expect(KeyUtil.getKeyById(null, k.publicPem, "public")).toMatchObject({ keyId: k.java.kid, type: "public" });
    const given = KeyUtil.getKeyById("kid-1", k.publicPem, "public");
    expect([given.keyId, spki(given.key)]).toEqual(["kid-1", k.java.derB64]);
    expect(spki(KeyUtil.generatePublicKey(b64(k.java.derB64)))).toBe(k.java.derB64);
  });

  it("reads private keys and keeps an empty key ID (Java's Optional.ofNullable); refuses a null or unknown type and no text", () => {
    expect(KeyUtil.getKeyById(undefined, RSA.privatePem, "private")).toMatchObject({
      keyId: defaultKeyId(RSA.privatePem),
      type: "private",
    });
    expect(KeyUtil.getKeyById("", RSA.publicPem, "public").keyId).toBe("");
    expect(() => KeyUtil.getKeyById("k", RSA.publicPem, anyArg("secret"))).toThrow(
      new LPGKeyError("Unknown type: secret"),
    );
    expect(() => KeyUtil.getKeyById("k", anyArg(null), anyArg(null))).toThrow(notNull("type"));
    for (const keyContent of [null, 42]) {
      expect(() => KeyUtil.getKeyById("k", anyArg(keyContent), "public")).toThrow(
        new TypeError("keyContent must be a string"),
      );
    }
  });

  it("generatePublicKey / generatePrivateKey: DER bytes (any view, any realm), LPGKeyError for a non-RSA or unreadable key", () => {
    const pkcs8 = RSA.privateKey.export({ type: "pkcs8", format: "der" });
    const view = new Uint8Array(pkcs8.length + 3);
    view.set(pkcs8, 3);
    expect(KeyUtil.generatePrivateKey(view.subarray(3)).export({ type: "pkcs8", format: "der" })).toEqual(pkcs8);
    const spkiDer = RSA.publicKey.export({ type: "spki", format: "der" });
    // Precondition: a vm context's Uint8Array is not this realm's (as in jsdom test environments).
    const otherRealm = runInNewContext("new Uint8Array(bytes)", { bytes: [...spkiDer] }) as Uint8Array;
    expect(otherRealm instanceof Uint8Array).toBe(false);
    expect(spki(KeyUtil.generatePublicKey(otherRealm))).toBe(spkiDer.toString("base64"));
    const ec = ecPair();
    expect(() => KeyUtil.generatePublicKey(ec.publicKey.export({ type: "spki", format: "der" }))).toThrow(
      new LPGKeyError("Invalid key: not an RSA key"),
    );
    expect(() => KeyUtil.generatePrivateKey(ec.privateKey.export({ type: "pkcs8", format: "der" }))).toThrow(
      new LPGKeyError("Invalid key: not an RSA key"),
    );
    for (const [f, message] of [
      [KeyUtil.generatePublicKey, "Invalid key: not an SPKI public key"],
      [KeyUtil.generatePrivateKey, "Invalid key: not a PKCS#8 private key"],
    ] as const) {
      expect(() => f(new Uint8Array([1, 2, 3]))).toThrow(new LPGKeyError(message));
      expect(() => f(new Uint8Array([1, 2, 3]))).toThrow(expect.objectContaining({ cause: expect.any(Error) }));
      expect(() => f(anyArg(null))).toThrow(notNull("keyData"));
      expect(() => f(anyArg("MIIB"))).toThrow(new TypeError("keyData must be a Uint8Array"));
    }
  });

  it.each(KEYS.md5.map((r) => [Buffer.from(r.dataB64, "base64").toString("utf8"), r] as const))(
    "getMd5Checksum(%j) as Java",
    (_, r) => {
      expect(KeyUtil.getMd5Checksum(b64(r.dataB64))).toBe(r.java);
    },
  );
});

describe("HashUtils (delegates to hash.ts; Java values from hash.json)", () => {
  it.each(HASH.hmac.map((r) => [JSON.stringify(r.data.slice(0, 24)), r] as const))(
    "hmacSha256 / hmacSha256Base64 of %s",
    (_, r) => {
      const mac = HashUtils.hmacSha256(new Uint8Array(Buffer.from(r.keyHex, "hex")), r.data);
      expect([Buffer.from(mac).toString("hex"), ...ownsBuffer(mac)]).toEqual([r.hex, true, 0, true]);
      expect(HashUtils.hmacSha256Base64(Buffer.from(r.keyHex, "hex"), r.data)).toBe(r.base64);
    },
  );

  it.each(HASH.sha256.map((r) => [JSON.stringify(r.data), r] as const))(
    "sha256Hex / hexEncode of %s, as a string and as its bytes",
    (_, r) => {
      expect([HashUtils.sha256Hex(r.data), HashUtils.hexEncode(r.data)]).toEqual([r.sha256Hex, r.hexEncode]);
      const bytes = new Uint8Array(Buffer.from(r.hexEncode, "hex"));
      expect([HashUtils.sha256Hex(bytes), HashUtils.hexEncode(bytes)]).toEqual([r.sha256Hex, r.hexEncode]);
    },
  );

  it("refuses what Java refuses: an empty key (Java IllegalArgumentException), null, wrong types", () => {
    expect(() => HashUtils.hmacSha256(new Uint8Array(0), "x")).toThrow(new TypeError("Empty key"));
    expect(() => HashUtils.hmacSha256Base64(new Uint8Array(0), "x")).toThrow(new TypeError("Empty key"));
    expect(() => HashUtils.hmacSha256(anyArg(null), "x")).toThrow(notNull("key"));
    expect(() => HashUtils.hmacSha256(new Uint8Array(1), anyArg(null))).toThrow(notNull("data"));
    expect(() => HashUtils.hmacSha256Base64(new Uint8Array(1), anyArg(new Uint8Array(1)))).toThrow(
      new TypeError("data must be a string"),
    );
    expect(() => HashUtils.sha256Hex(anyArg(undefined))).toThrow(notNull("data"));
    expect(() => HashUtils.hexEncode(anyArg(7))).toThrow(new TypeError("data must be a string or a Uint8Array"));
  });

  it("hashes a string's Java bytes from their own buffer, never Node's shared Buffer pool (account numbers are hashed)", () => {
    const updates = [createHmac("sha256", "k"), createHash("sha256")].map((h) =>
      vi.spyOn(Object.getPrototypeOf(h), "update"),
    );
    const toHex = vi.spyOn(Buffer.prototype, "toString");
    try {
      HashUtils.hmacSha256(new Uint8Array(1), "123456789");
      HashUtils.sha256Hex("123456789");
      HashUtils.hexEncode("123456789");
      const hexed = (toHex.mock.contexts as Buffer[]).slice(-1);
      toHex.mockRestore();
      const fed = [...updates.flatMap((u) => u.mock.calls.map(([d]) => d as Uint8Array)), ...hexed];
      expect(fed.map((d) => [Buffer.from(d).toString(), d.byteOffset, d.buffer.byteLength])).toEqual(
        Array(3).fill(["123456789", 0, 9]),
      );
    } finally {
      for (const u of [...updates, toHex]) u.mockRestore();
    }
  });

  it("hashes only the bytes a view covers", () => {
    const whole = new Uint8Array([9, 0x61, 0x62, 0x63, 9]);
    expect(HashUtils.hexEncode(whole.subarray(1, 4))).toBe("616263");
    expect(HashUtils.sha256Hex(whole.subarray(1, 4))).toBe(HashUtils.sha256Hex("abc"));
  });
});

describe("static-only classes, as Java's (private constructors)", () => {
  it("cannot be constructed from TypeScript (pretest type-checks this file)", () => {
    // The checks are the @ts-expect-error lines; running them also covers the private constructors.
    // @ts-expect-error the constructor is private
    expect(new KeyUtil()).toBeInstanceOf(KeyUtil);
    // @ts-expect-error the constructor is private
    expect(new HashUtils()).toBeInstanceOf(HashUtils);
  });
});

describe("secretKeyBytes (Java VerificationKey.getSecretKeyBytes)", () => {
  it("decodes as Java's Base64.getDecoder() (base64.ts's decoder, pinned by base64.json), padding optional, into a fresh Uint8Array", () => {
    const b = secretKeyBytes({ secretKey: "AAEC/w==" });
    expect([[...b], ...ownsBuffer(b)]).toEqual([[0, 1, 2, 255], true, 0, true]);
    expect(secretKeyBytes({ secretKey: "AAEC/w" })).toEqual(new Uint8Array([0, 1, 2, 255]));
    expect(ownsBuffer(secretKeyBytes({ secretKey: "" }))).toEqual([true, 0, true]);
  });

  it("a TypeError where Java throws: URL-safe or broken Base64, a non-string, null", () => {
    for (const secretKey of ["AAEC_w==", "AAE=C", "A"]) {
      expect(() => secretKeyBytes({ secretKey }), secretKey).toThrow(new TypeError("Illegal base64 secret key"));
    }
    expect(() => secretKeyBytes({ secretKey: anyArg(12) })).toThrow(new TypeError("secretKey must be a string"));
    expect(() => secretKeyBytes({})).toThrow(notNull("secretKey"));
    expect(() => secretKeyBytes(anyArg(null))).toThrow(notNull("verificationKey"));
  });
});
