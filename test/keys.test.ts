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
 * The key providers (src/keys/keys.ts). Java expectations (test/vectors/keys.json, recorded from the Java SDK's
 * KeyUtil and key providers): the default key ID and the key of each public test key, the 8192-byte limit, and
 * provider lookups. Ports the cases of Java's SecurityKeyProvidersTest and KeyUtilTest (key IDs, limits, composite
 * fallback, missing file, required arguments); private keys are made fresh here (test/setup/keys.ts).
 */
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { LPGKeyError, Messages } from "../src/errors/errors.js";
import {
  CompositeSecurityKeyProvider,
  defaultKeyId,
  FileSecurityKeyProvider,
  parseKey,
  parseKeyText,
  requireKey,
  rsaKey,
  type SecurityKey,
  type SecurityKeyProvider,
  StringSecurityKeyProvider,
} from "../src/keys/keys.js";
import { javaUtf8Bytes } from "../src/util/java-text.js";
import { anyArg, notNull, rejection } from "./setup/assert.js";
import {
  ecPair,
  holding,
  JAVA_KEYS,
  javaKey,
  javaPublicPem,
  KEYS as V,
  type LookupResult,
  rsaPair,
  securityKey,
} from "./setup/keys.js";

const der = (k: SecurityKey | undefined) => k?.key.export({ type: "spki", format: "der" }).toString("base64");
const pad = (pem: string, bytes: number) => pem + "\n".repeat(bytes - Buffer.byteLength(pem));
const DIR = mkdtempSync(join(tmpdir(), "lpg-keys-"));
afterAll(() => rmSync(DIR, { recursive: true, force: true }));
function file(name: string, text: string): string {
  writeFileSync(join(DIR, name), text);
  return join(DIR, name);
}
const RSA = rsaPair();
const found = (keyId: string): SecurityKeyProvider => holding({ keyId, type: "public", key: RSA.publicKey });
const none: SecurityKeyProvider = { getKeyById: async () => undefined };

describe("public test keys, as Java reads them", () => {
  it.each(JAVA_KEYS.map((k) => [k.name, k] as const))("%s: default key ID and key bytes", async (_, k) => {
    const provider = new StringSecurityKeyProvider(k.publicPem);
    if ("error" in k.java) {
      await expect(provider.getKeyById(undefined, "public")).rejects.toThrow(new LPGKeyError(k.ts!.message));
      return;
    }
    const key = await provider.getKeyById(null, "public");
    expect(key).toMatchObject({ keyId: k.java.kid, type: "public" });
    expect(der(key)).toBe(k.java.derB64);
    expect(defaultKeyId(k.publicPem)).toBe(k.java.kid);
  });

  it.each(V.sizeLimit.map((r) => [`${r.bytes} bytes${r.loneSurrogate ? " (one a lone surrogate)" : ""}`, r] as const))(
    "PEM text of %s, as a string and as a file",
    async (_, r) => {
      // Java counts a lone surrogate as one byte ('?'); Buffer.byteLength counts it as three.
      const base = javaPublicPem(r.pem) + (r.loneSurrogate ? "\uD800" : "");
      const pem = base + "\n".repeat(r.bytes - Buffer.byteLength(base) + (r.loneSurrogate ? 2 : 0));
      const outcome = r.ts ?? r.java;
      const lookup = new StringSecurityKeyProvider(pem).getKeyById(undefined, "public");
      if ("kid" in outcome) expect((await lookup)?.keyId).toBe(outcome.kid);
      else await expect(lookup).rejects.toThrow(new LPGKeyError(outcome.message));
      if (r.loneSurrogate) return; // a file holds bytes, not UTF-16
      const path = file(`pad-${r.bytes}.pem`, pem);
      const fromFile = new FileSecurityKeyProvider(path).getKeyById(undefined, "public");
      if ("kid" in outcome) expect((await fromFile)?.keyId).toBe(outcome.kid);
      else await expect(fromFile).rejects.toThrow(new LPGKeyError(`File ${path} exceeds maximum allowed file size`));
    },
  );

  const PEMS: Record<string, string> = {
    "amazon-signing": javaPublicPem("amazon-signing"),
    "partner-encryption": javaPublicPem("partner-encryption"),
    "amazon-signing padded to 8193 bytes": pad(javaPublicPem("amazon-signing"), 8193),
  };
  /** One lookup against its recorded outcome; key bytes are compared with Java's `derB64` for that key. */
  async function check(got: Promise<SecurityKey | undefined>, { java, ts }: LookupResult, dir = DIR) {
    if (java === null) return expect(await got).toBeUndefined();
    if ("kid" in java) {
      const k = await got;
      const recorded = javaKey(java.key).java;
      expect([k?.keyId, der(k)]).toEqual([java.kid, "derB64" in recorded ? recorded.derB64 : undefined]);
      return;
    }
    const e = await rejection(got);
    if (ts && "code" in ts) return expect(e).toMatchObject({ code: ts.code });
    expect(e).toMatchObject({ constructor: LPGKeyError, message: ts!.message.replace("<dir>", dir) });
    const causes: unknown[] = e.cause instanceof AggregateError ? e.cause.errors : [];
    expect(causes).toHaveLength(ts!.causes ?? 0);
    for (const c of causes) expect(c).toBeInstanceOf(LPGKeyError);
  }

  it.each(V.providers.map((r) => [r.name, r] as const))("lookups: %s", async (_, r) => {
    const list = r.providers.map((s) => s && new StringSecurityKeyProvider(PEMS[s.pem], s.kid));
    const p = r.composite ? new CompositeSecurityKeyProvider(list) : list[0]!;
    for (const [i, l] of r.lookups.entries()) await check(p.getKeyById(l.keyId, l.type), r.results[i]);
  });

  it.each(V.fileProviders.map((r) => [r.name, r] as const))("file lookups: %s", async (_, r) => {
    const text = r.pem === null ? undefined : r.bytes ? pad(javaPublicPem(r.pem), r.bytes) : javaPublicPem(r.pem);
    const path = text === undefined ? join(DIR, `${r.file}.pem`) : file(`${r.file}.pem`, text);
    const p = new FileSecurityKeyProvider(path, r.kid);
    for (const [i, l] of r.lookups.entries()) await check(p.getKeyById(l.keyId, l.type), r.results[i]);
  });
});

describe("parseKey", () => {
  it("reads PKCS#8 and SPKI PEM with Java's whitespace (\\s) only; armour optional, removed wherever it appears", () => {
    const messy = (pem: string) => pem.replace(/\n/g, "\r\n\t").replace("-----\r\n\t", "-----\v\f ");
    expect(parseKey(messy(RSA.privatePem), "private").export({ type: "pkcs8", format: "pem" })).toBe(RSA.privatePem);
    const spki = RSA.publicKey.export({ type: "spki", format: "der" });
    expect(parseKey(messy(RSA.publicPem), "public").export({ type: "spki", format: "der" })).toEqual(spki);
    const body = RSA.publicPem.split("\n").slice(1, -2).join("\n");
    for (const pem of [body, `-----BEGIN PUBLIC KEY-----${body}-----END PUBLIC KEY----------BEGIN PUBLIC KEY-----`]) {
      expect(parseKey(pem, "public").export({ type: "spki", format: "der" })).toEqual(spki);
    }
    for (const space of ["\u00a0", "\u2028", "\ufeff"]) {
      expect(() => parseKey(RSA.publicPem.replace("\n", `\n${space}`), "public"), JSON.stringify(space)).toThrow(
        new LPGKeyError("Invalid key: not Base64"),
      );
    }
  });

  it("refuses the wrong armour, PKCS#1, non-Base64, non-DER, non-RSA keys and an unknown type with LPGKeyError", () => {
    const pkcs1 = RSA.privateKey.export({ type: "pkcs1", format: "pem" }).toString();
    const cases: [string, "public" | "private", string][] = [
      [RSA.privatePem, "public", "Invalid key: a private key PEM where a public key is expected"],
      [pkcs1, "public", "Invalid key: a private key PEM where a public key is expected"],
      [RSA.publicPem, "private", "Invalid key: a public key PEM where a private key is expected"],
      [
        pkcs1,
        "private",
        "Invalid key: not a PKCS#8 private key (PKCS#1: convert it with `openssl pkcs8 -topk8 -nocrypt`)",
      ],
      ["-----BEGIN PUBLIC KEY-----\nnot*base64\n-----END PUBLIC KEY-----", "public", "Invalid key: not Base64"],
      ["-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----", "public", "Invalid key: not an SPKI public key"],
      ["AAAA", "private", "Invalid key: not a PKCS#8 private key"],
      [ecPair().publicPem, "public", "Invalid key: not an RSA key"],
      [ecPair().privatePem, "private", "Invalid key: not an RSA key"],
      [RSA.publicPem, anyArg("PUBLIC"), "Unknown type: PUBLIC"],
    ];
    for (const [pem, type, message] of cases)
      expect(() => parseKey(pem, type), message).toThrow(new LPGKeyError(message));
    expect(() => parseKey("AAAA", "public")).toThrow(expect.objectContaining({ cause: expect.any(Error) }));
  });

  it("rsaKey: the one RSA check, with the key type when one is asked for", () => {
    expect(rsaKey(RSA.privateKey)).toBe(RSA.privateKey);
    expect(rsaKey(RSA.publicKey, "public")).toBe(RSA.publicKey);
    expect(() => rsaKey(RSA.privateKey, "public")).toThrow(
      new LPGKeyError("Invalid key: a private key where a public key is expected"),
    );
    expect(() => rsaKey(ecPair().publicKey, "public")).toThrow(new LPGKeyError("Invalid key: not an RSA key"));
  });

  it("counts the size limit in Java's UTF-8 bytes, not characters", () => {
    expect(() => parseKeyText("é".repeat(4097), "public")).toThrow(new LPGKeyError(Messages.KEY_TOO_LARGE)); // 8194 bytes
    expect(() => parseKeyText(pad(javaPublicPem("amazon-signing"), 8192), "public")).not.toThrow();
  });

  it("the default key ID hashes Java's bytes: an unpaired surrogate is '?'; those bytes are unpooled", () => {
    expect(defaultKeyId("a\uD800b")).toBe(defaultKeyId("a?b"));
    expect(defaultKeyId(new Uint8Array([0x61, 0x3f, 0x62]))).toBe(defaultKeyId("a?b"));
    const bytes = javaUtf8Bytes("a\uD800é");
    expect([[...bytes], bytes.byteOffset, bytes.buffer.byteLength]).toEqual([[0x61, 0x3f, 0xc3, 0xa9], 0, 4]); // its own buffer, not Node's pool
  });
});

describe("StringSecurityKeyProvider and FileSecurityKeyProvider", () => {
  it("answer only for their expected key ID (or none, null included), without reading the key for another ID", async () => {
    for (const p of [
      new StringSecurityKeyProvider("not a key", "k1"),
      new FileSecurityKeyProvider(join(DIR, "missing.pem"), "k1"),
    ]) {
      expect(await p.getKeyById("k2", "public")).toBeUndefined();
    }
    expect((await new StringSecurityKeyProvider(RSA.publicPem, "k1").getKeyById(null, "public"))?.keyId).toBe("k1");
    const p = new FileSecurityKeyProvider(file("any.pem", RSA.publicPem), null);
    expect((await p.getKeyById("whatever", "public"))?.keyId).toBe("whatever");
    expect((await p.getKeyById(undefined, "public"))?.keyId).toBe(defaultKeyId(RSA.publicPem));
  });

  it("the string provider keeps one parsed key per type, and a refusal for one type does not answer the other", async () => {
    const p = new StringSecurityKeyProvider(RSA.privatePem, "k");
    const a = await p.getKeyById("k", "private");
    expect(a?.key).toBe((await p.getKeyById(undefined, "private"))?.key);
    await expect(p.getKeyById("k", "public")).rejects.toThrow("a private key PEM where a public key is expected");
    const pub = new StringSecurityKeyProvider(RSA.publicPem);
    expect(await pub.getKeyById(undefined, "public")).toBeDefined();
    await expect(pub.getKeyById(undefined, "private")).rejects.toThrow(
      "a public key PEM where a private key is expected",
    );
  });

  it("a null key type is refused (Java @NonNull), as is a type that is neither public nor private", async () => {
    const missing = new FileSecurityKeyProvider(join(DIR, "missing.pem"));
    const providers = [new StringSecurityKeyProvider(RSA.publicPem), missing, new CompositeSecurityKeyProvider([])];
    for (const p of providers) await expect(p.getKeyById("k", anyArg(null))).rejects.toThrow(notNull("type"));
    await expect(new StringSecurityKeyProvider(RSA.publicPem).getKeyById("k", anyArg("PUBLIC"))).rejects.toThrow(
      new LPGKeyError("Unknown type: PUBLIC"),
    );
    const composite = new CompositeSecurityKeyProvider([new StringSecurityKeyProvider(RSA.publicPem)]);
    await expect(composite.getKeyById("k", anyArg("PUBLIC"))).rejects.toThrow(new LPGKeyError("Unknown type: PUBLIC")); // not "Key not found"
  });

  it("FileSecurityKeyProvider reads private keys too", async () => {
    const key = await new FileSecurityKeyProvider(file("private.pem", RSA.privatePem), "p").getKeyById("p", "private");
    expect(key?.key.export({ type: "pkcs8", format: "pem" })).toBe(RSA.privatePem);
  });

  it("FileSecurityKeyProvider reads the file on every lookup, and passes on a read error", async () => {
    const path = file("rotating.pem", RSA.publicPem);
    const p = new FileSecurityKeyProvider(path, "k");
    expect(der(await p.getKeyById("k", "public"))).toBe(der(securityKey("", RSA, "public")));
    const next = rsaPair();
    writeFileSync(path, next.publicPem);
    expect(der(await p.getKeyById("k", "public"))).toBe(der(securityKey("", next, "public")));
    await expect(
      new FileSecurityKeyProvider(join(DIR, "missing.pem")).getKeyById(undefined, "public"),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.skipIf(process.platform !== "linux")(
    "FileSecurityKeyProvider closes the file after a read, a refusal and a read error",
    async () => {
      const openFds = () => readdirSync("/proc/self/fd").length;
      const before = openFds();
      await new FileSecurityKeyProvider(file("ok.pem", RSA.publicPem)).getKeyById(undefined, "public");
      await expect(
        new FileSecurityKeyProvider(file("big.pem", pad(RSA.publicPem, 8193))).getKeyById(undefined, "public"),
      ).rejects.toThrow(LPGKeyError);
      await expect(new FileSecurityKeyProvider(DIR).getKeyById(undefined, "public")).rejects.toMatchObject({
        code: "EISDIR",
      });
      expect(openFds()).toBe(before);
    },
  );

  it.skipIf(process.platform === "win32")(
    "FileSecurityKeyProvider escapes control characters of the path in the size error, and names a file URL",
    async () => {
      const path = file("k\nFAKE LOG LINE.pem", pad(RSA.publicPem, 8193));
      await expect(new FileSecurityKeyProvider(path).getKeyById(undefined, "public")).rejects.toThrow(
        new LPGKeyError(`File ${DIR}/k\\u000aFAKE LOG LINE.pem exceeds maximum allowed file size`),
      );
      // A plain-JS caller may pass a file URL, which the file system accepts: the message names it.
      const url = pathToFileURL(path);
      await expect(new FileSecurityKeyProvider(anyArg(url)).getKeyById(undefined, "public")).rejects.toThrow(
        new LPGKeyError(`File ${url.href} exceeds maximum allowed file size`),
      );
    },
  );

  it.skipIf(process.platform === "win32")(
    "FileSecurityKeyProvider stops reading an endless file after 8193 bytes",
    async () => {
      await expect(new FileSecurityKeyProvider("/dev/zero").getKeyById(undefined, "public")).rejects.toThrow(
        new LPGKeyError("File /dev/zero exceeds maximum allowed file size"),
      );
    },
  );
});

describe("CompositeSecurityKeyProvider", () => {
  const throws = (e: Error): SecurityKeyProvider => ({ getKeyById: async () => Promise.reject(e) });

  it("keeps its own copy of the list, skips null and undefined, and the first key found wins; the list is required", async () => {
    const list: (SecurityKeyProvider | undefined | null)[] = [undefined, null, none, found("a"), found("b")];
    const c = new CompositeSecurityKeyProvider(list);
    list.splice(0, list.length, found("z"));
    expect((await c.getKeyById("a", "public")).keyId).toBe("a");
    expect(() => new CompositeSecurityKeyProvider(anyArg(null))).toThrow(notNull("providers"));
  });

  it("a provider that throws is skipped; when none has the key, the failures are the cause and kid is set", async () => {
    const boom = new Error("boom");
    expect((await new CompositeSecurityKeyProvider([throws(boom), found("b")]).getKeyById("b", "public")).keyId).toBe(
      "b",
    );
    const e = (await rejection(
      new CompositeSecurityKeyProvider([throws(boom), none]).getKeyById("a\nb", "public"),
    )) as LPGKeyError;
    expect(e).toMatchObject({ message: "Key not found for keyId: a\\u000ab", kid: "a\\u000ab" });
    expect((e.cause as AggregateError).errors).toEqual([boom]);
    const bare = (await rejection(new CompositeSecurityKeyProvider([none]).getKeyById(null, "public"))) as LPGKeyError;
    expect([bare.message, bare.kid, "cause" in bare]).toEqual(["Key not found for keyId: null", undefined, false]);
  });
});

describe("requireKey", () => {
  it("returns the key, or LPGKeyError naming the role (key ID escaped); a non-key error passes through unchanged", async () => {
    expect((await requireKey(found("k"), "k", "public", "signing")).keyId).toBe("k");
    await expect(requireKey(none, undefined, "private", "signing")).rejects.toThrow(
      new LPGKeyError("Key not found for keyId: null (signing)"),
    );
    await expect(requireKey(none, "a\nb", "private", "signing")).rejects.toMatchObject({
      message: "Key not found for keyId: a\\u000ab (signing)",
      kid: "a\\u000ab",
    });
    const inner = new LPGKeyError("Key exceeds maximum allowed size");
    const e = (await rejection(
      requireKey({ getKeyById: () => Promise.reject(inner) }, "k", "private", "decryption"),
    )) as LPGKeyError;
    expect(e).toMatchObject({ message: "Key exceeds maximum allowed size (decryption)", cause: inner, kid: "k" });
    const other = new TypeError("bad provider");
    await expect(requireKey({ getKeyById: () => Promise.reject(other) }, "k", "public", "x")).rejects.toBe(other);
  });
});
