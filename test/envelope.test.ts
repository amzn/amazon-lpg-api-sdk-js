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
 * The Lending Partner Gateway (LPG) message envelope (src/jose/envelope.ts). Java expectations
 * (test/vectors/envelope.json, recorded from the Java SDK's LPGMessageHandler): the verdict on response JWSs and JWE
 * headers of every shape the parser has a rule for, Java's own TKZ and request JWSs, and the JWE header of a Java
 * request. Ports the envelope cases of Java's LPGMessageHandlerTest, LPGMessageDecrypterTest,
 * LPGMessageSignerAndVerifierTest and RequestClaimsTest; the rest is a round trip with fresh keys, opened with `jose`
 * directly.
 */
import { execFileSync } from "node:child_process";
import { constants, createCipheriv, publicEncrypt, randomBytes, sign } from "node:crypto";
import { join } from "node:path";
import { compactDecrypt, CompactEncrypt, compactVerify, CompactSign } from "jose";
import { describe, expect, it, vi } from "vitest";
import { LPGEncryptionError, LPGError, LPGSignatureError, Messages } from "../src/errors/errors.js";
import {
  claimsPayload,
  decryptAndVerify,
  decryptJwe,
  encryptJws,
  signAndEncrypt,
  signPs256,
  tkzSign,
  tkzSignAndEncrypt,
  verifyJws,
} from "../src/jose/envelope.js";
import {
  CompositeSecurityKeyProvider,
  type SecurityKey,
  type SecurityKeyProvider,
  StringSecurityKeyProvider,
} from "../src/keys/keys.js";
import { anyArg, rejection } from "./setup/assert.js";
import { ecPair, holding, javaPublicPem, rsaPair, securityKey } from "./setup/keys.js";
import { readVectors } from "./setup/vectors.js";

type Outcome = { payload: string | null } | { error: string; message: string };
interface Row {
  name: string;
  jws?: string;
  jwe?: string;
  java: Outcome;
  ts?: Outcome;
  why?: string;
}
const V = readVectors<{
  jws: Row[];
  jwe: Row[];
  javaTokens: { op: "sign" | "signWithPsa"; payload: string; jws: string }[];
  javaRequestJweHeader: string;
  headerLimit: Record<"20000" | "20001" | "ts20001", Outcome>;
}>("envelope.json");

const provider = (...names: string[]) =>
  new CompositeSecurityKeyProvider(names.map((n) => new StringSecurityKeyProvider(javaPublicPem(n), n)));
const AMAZON_SIGNING = provider("amazon-signing", "amazon-signing-standby");
const outcome = async (p: Promise<string>): Promise<Outcome> =>
  p.then(
    (payload) => ({ payload }),
    (e: Error) => ({ error: e.constructor.name, message: e.message }),
  );
/** Java's exception class as the TS class of the same name (`LPGSignatureException` is `LPGSignatureError`). */
const asTs = (o: Outcome): Outcome => ("error" in o ? { ...o, error: o.error.replace(/Exception$/, "Error") } : o);
const segmentText = (token: string, i: number) => Buffer.from(token.split(".")[i], "base64url").toString();
const segment = (token: string, i: number) => JSON.parse(segmentText(token, i)) as Record<string, unknown>;

const PARTNER_SIGNING = rsaPair();
const PARTNER_ENCRYPTION = rsaPair();
const PARTNER_STANDBY = rsaPair();
const AMAZON = rsaPair();
const WEAK = rsaPair(1024);
const b64u = (b: Uint8Array | string) => Buffer.from(b).toString("base64url");
/** A real RS256 JWS by the 1024-bit key (made with node:crypto, as jose refuses to sign with it). */
function weakJws(): string {
  const input = `${b64u(JSON.stringify({ alg: "RS256", kid: "weak" }))}.${b64u('{"payload":"x"}')}`;
  return `${input}.${b64u(sign("sha256", Buffer.from(input), WEAK.privateKey))}`;
}
/** A real RSA-OAEP-256/A256GCM JWE to the 1024-bit key (made with node:crypto, as jose refuses to encrypt to it). */
function weakJwe(): string {
  const header = b64u(JSON.stringify({ alg: "RSA-OAEP-256", enc: "A256GCM", kid: "partner-encryption" }));
  const cek = randomBytes(32);
  const iv = randomBytes(12);
  const wrapped = publicEncrypt(
    { key: WEAK.publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
    cek,
  );
  const cipher = createCipheriv("aes-256-gcm", cek, iv).setAAD(Buffer.from(header));
  const ciphertext = Buffer.concat([cipher.update("a.b.c"), cipher.final()]);
  return [header, b64u(wrapped), b64u(iv), b64u(ciphertext), b64u(cipher.getAuthTag())].join(".");
}

describe("Java verdicts on response envelopes", () => {
  it.each(V.jws.map((r) => [r.name, r] as const))("JWS %s", async (_, r) => {
    expect(await outcome(verifyJws(r.jws!, AMAZON_SIGNING).then(claimsPayload))).toEqual(asTs(r.ts ?? r.java));
  });

  it.each(V.jwe.map((r) => [r.name, r] as const))("JWE %s", async (_, r) => {
    // A public key stands in for the partner's private key: every row fails before decryption, as it does in Java.
    const decryption = new StringSecurityKeyProvider(javaPublicPem("partner-encryption"), "partner-encryption");
    expect(await outcome(decryptAndVerify(r.jwe!, decryption, AMAZON_SIGNING))).toEqual(asTs(r.ts ?? r.java));
  });

  it("differs from Java only on a non-SDK exception or null in Java, bytes that are not UTF-8, an empty crit, URI syntax, or raw header text", () => {
    const differing = [...V.jws, ...V.jwe].filter((r) => r.ts);
    expect(differing).toHaveLength(38);
    for (const r of differing) {
      expect(r.why).toMatch(
        /^(Java: an? (NullPointer|IllegalArgument|ClassCast)Exception|Java returns null|Java decodes|jose refuses|TS checks that jku|TS escapes)/,
      );
    }
  });
});

describe("Java's own tokens", () => {
  it.each(V.javaTokens.map((t) => [`${t.op} ${JSON.stringify(t.payload)}`, t] as const))(
    "%s verifies here; the TS signer writes the same header bytes and claims",
    async (_, t) => {
      const signer = t.op === "sign" ? "partner-encryption" : "partner-signing";
      const javaPayload = claimsPayload(await verifyJws(t.jws, provider(signer)));
      expect(javaPayload).toBe(t.payload.replace(/\p{Surrogate}/gu, "?")); // Java sends an unpaired surrogate as '?'
      const k = securityKey(signer, PARTNER_SIGNING, "private");
      const mine = t.op === "sign" ? await tkzSign(t.payload, k) : await signPs256(t.payload, k);
      expect(mine.split(".")[0]).toBe(t.jws.split(".")[0]);
      const [java, ts] = [segment(t.jws, 1), segment(mine, 1)];
      expect(Object.keys(ts).sort()).toEqual(Object.keys(java).sort());
      expect(ts.payload).toBe(java.payload);
    },
  );

  it("a request JWE header is Java's, byte for byte", async () => {
    const jwe = await encryptJws("a.b.c", securityKey("amazon-encryption", AMAZON, "public"));
    expect(segmentText(jwe, 0)).toBe(V.javaRequestJweHeader);
  });
});

describe("request: signAndEncrypt", () => {
  it("is a PS256 JWS (typ lpg-req+jwt, kid) with payload, iat, nbf = iat, exp = iat + 300 and a fresh jti, in a JWE", async () => {
    const now = 1_700_000_000_999;
    const signing = securityKey("partner-signing", PARTNER_SIGNING, "private");
    const jwe = await signAndEncrypt('{"a":"b/c"}', signing, securityKey("amazon-encryption", AMAZON, "public"), now);
    const { plaintext, protectedHeader } = await compactDecrypt(jwe, AMAZON.privateKey, {
      keyManagementAlgorithms: ["RSA-OAEP-256"],
    });
    expect(protectedHeader).toEqual({ alg: "RSA-OAEP-256", enc: "A256GCM", cty: "JWT", kid: "amazon-encryption" });
    const jws = new TextDecoder().decode(plaintext);
    const { payload, protectedHeader: jwsHeader } = await compactVerify(jws, PARTNER_SIGNING.publicKey, {
      algorithms: ["PS256"],
    });
    expect(jwsHeader).toEqual({ alg: "PS256", typ: "lpg-req+jwt", kid: "partner-signing" });
    const claims = JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(claims).toEqual({
      payload: '{"a":"b/c"}',
      iat: 1_700_000_000,
      nbf: 1_700_000_000,
      exp: 1_700_000_300,
      jti: expect.stringMatching(uuid),
    });
    const again = segment(await signPs256("x", signing), 1);
    expect(again.jti).not.toBe(claims.jti);
    expect(Math.abs((again.iat as number) - Date.now() / 1000)).toBeLessThan(5);
  });

  it("a key jose cannot use (public, EC, under 2048 bits) is LPGSignatureError / LPGEncryptionError with the cause", async () => {
    for (const k of [securityKey("k", PARTNER_SIGNING, "public"), securityKey("k", WEAK, "private")]) {
      for (const [sign, message] of [
        [() => signPs256("x", k), Messages.FAILED_TO_SIGN],
        [() => tkzSign("x", k), Messages.FAILED_TO_SIGN_LEGACY],
      ] as const) {
        expect(await rejection(sign())).toMatchObject({
          constructor: LPGSignatureError,
          message,
          cause: expect.any(Error),
          kid: "k",
        });
      }
    }
    for (const k of [securityKey("k", ecPair(), "public"), securityKey("k", WEAK, "public")]) {
      expect(await rejection(encryptJws("a.b.c", k))).toMatchObject({
        constructor: LPGEncryptionError,
        message: Messages.FAILED_TO_ENCRYPT,
        cause: expect.any(Error),
        kid: "k",
      });
    }
  });
});

describe("response: decryptAndVerify", () => {
  const server = (payload: string, encryptTo: SecurityKey) =>
    signAndEncrypt(payload, securityKey("amazon-signing", AMAZON, "private"), encryptTo);
  const decryption = holding(
    securityKey("partner-encryption", PARTNER_ENCRYPTION, "private"),
    securityKey("standby", PARTNER_STANDBY, "private"),
  );
  const verification = holding(securityKey("amazon-signing", AMAZON, "public"));
  const toPartner = () => server("x", securityKey("partner-encryption", PARTNER_ENCRYPTION, "public"));

  it("decrypts with the key the JWE kid names, verifies, and returns the payload claim", async () => {
    expect(
      await decryptAndVerify(
        await server('{"x":1}', securityKey("standby", PARTNER_STANDBY, "public")),
        decryption,
        verification,
      ),
    ).toBe('{"x":1}');
    const jwe = await server("é\u{1F600}", securityKey("partner-encryption", PARTNER_ENCRYPTION, "public"));
    expect(await decryptAndVerify(jwe, decryption, verification)).toBe("é\u{1F600}");
    expect(await decryptJwe(jwe, decryption)).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
  });

  it("trims what Java's String.trim() trims (every character up to U+0020), as Nimbus does", async () => {
    const jwe = await toPartner();
    for (const padded of [`\n ${jwe}\t`, `${jwe}\u0001`, `\u0000${jwe}`])
      expect(await decryptAndVerify(padded, decryption, verification)).toBe("x");
    // A leading BOM is not trimmed: it is part of the authenticated header text, so decryption fails, as in Java.
    expect(await rejection(decryptJwe(`\uFEFF${jwe}`, decryption))).toMatchObject({
      message: Messages.FAILED_TO_DECRYPT,
    });
    // Nimbus would skip a stray character inside a segment; jose does not (a difference from Java).
    expect(await rejection(decryptJwe(`${jwe}\u00a0`, decryption))).toMatchObject({
      message: Messages.FAILED_TO_DECRYPT,
    });
    // The inner JWS keeps a leading BOM of the JWE content, as Java does, so its signature fails.
    const jws = await tkzSign("x", securityKey("amazon-signing", AMAZON, "private"));
    const bomJwe = await encryptJws(`\uFEFF${jws}`, securityKey("partner-encryption", PARTNER_ENCRYPTION, "public"));
    expect(await rejection(decryptAndVerify(bomJwe, decryption, verification))).toMatchObject({
      message: Messages.FAILED_TO_VERIFY,
    });
  });

  it("header text in messages and causes is escaped or left out: JWS alg, JWE enc, crit names, numbers out of range", async () => {
    const lineBreakAlg = `${b64u(JSON.stringify({ alg: "RS\n256", kid: "amazon-signing" }))}.${b64u('{"payload":"x"}')}.AAAA`;
    expect(await rejection(verifyJws(lineBreakAlg, AMAZON_SIGNING))).toMatchObject({
      message: Messages.INVALID_JWS_ALGORITHM + "RS\\u000a256",
    });
    const lineBreakEnc = [
      b64u(JSON.stringify({ alg: "RSA-OAEP-256", enc: "A\n", kid: "x" })),
      "AAAA",
      "AAAA",
      "AAAA",
      "AAAA",
    ].join(".");
    expect(await rejection(decryptJwe(lineBreakEnc, holding()))).toMatchObject({
      message: Messages.INVALID_ENCRYPTION_METHOD + "A\\u000a",
    });
    // The crit check runs before the signature, so the token needs no valid signature.
    const crit = `${b64u(JSON.stringify({ alg: "RS256", kid: "amazon-signing", crit: ["x-secret\nname"] }))}.e30.AAAA`;
    const critError = await rejection(verifyJws(crit, verification));
    expect(critError).toMatchObject({
      message: Messages.FAILED_TO_VERIFY,
      cause: new Error("Unsupported critical header member"),
    });
    const critJwe = [
      b64u(JSON.stringify({ alg: "RSA-OAEP-256", enc: "A256GCM", kid: "partner-encryption", crit: ["x"] })),
      "AAAA",
      "AAAA",
      "AAAA",
      "AAAA",
    ].join(".");
    expect(
      await rejection(decryptJwe(critJwe, holding(securityKey("partner-encryption", PARTNER_ENCRYPTION, "private")))),
    ).toMatchObject({ message: Messages.FAILED_TO_DECRYPT, cause: new Error("Unsupported critical header member") });
    const huge = `${b64u('{"alg":"RS256","n":1e400}')}.e30.AAAA`;
    expect((await rejection(verifyJws(huge, verification))).cause).toEqual(new SyntaxError("JSON number out of range"));
  });

  it("a header that does not parse names the rule it breaks in the cause, never the header text", async () => {
    const repeated = V.jws.find((r) => r.name === "kid repeated after a non-null value")!.jws!;
    const e = await rejection(verifyJws(repeated, AMAZON_SIGNING));
    expect(e).toMatchObject({
      message: Messages.FAILED_TO_PARSE_PAYLOAD,
      cause: new SyntaxError("JOSE header not a JSON object, or a member repeated"),
    });
    const typ = V.jws.find((r) => r.name === "typ a number")!.jws!;
    expect((await rejection(verifyJws(typ, AMAZON_SIGNING))).cause).toEqual(
      new SyntaxError("JOSE header typ of the wrong type"),
    );
    const notJson = V.jws.find((r) => r.name === "header not JSON")!.jws!;
    const cause = (await rejection(verifyJws(notJson, AMAZON_SIGNING))).cause as Error;
    expect([cause.name, cause.message.includes("PS256")]).toEqual(["SyntaxError", false]);
  });

  it("asks for the key the kid names, of the right type; no kid asks for undefined (Java: null)", async () => {
    const noKid = await new CompactEncrypt(new TextEncoder().encode("a.b.c"))
      .setProtectedHeader({ alg: "RSA-OAEP-256", enc: "A256GCM" })
      .encrypt(PARTNER_ENCRYPTION.publicKey);
    const asked: unknown[] = [];
    const first: SecurityKeyProvider = {
      getKeyById: async (kid, type) => (
        asked.push([kid, type]),
        securityKey("partner-encryption", PARTNER_ENCRYPTION, "private")
      ),
    };
    expect([await decryptJwe(noKid, first), asked]).toEqual(["a.b.c", [[undefined, "private"]]]);
    const verifier: SecurityKeyProvider = {
      getKeyById: async (kid, type) => (asked.push([kid, type]), securityKey("amazon-signing", AMAZON, "public")),
    };
    await verifyJws(await tkzSign("x", securityKey("amazon-signing", AMAZON, "private")), verifier);
    expect(asked[1]).toEqual(["amazon-signing", "public"]);
  });

  it("key lookup failures, a wrong or short key, and content that is not UTF-8", async () => {
    const jwe = await toPartner();
    const boom = new Error("boom");
    const kid = "partner-encryption";
    const cases: [() => Promise<unknown>, string, Record<string, unknown>][] = [
      [
        () => decryptJwe(jwe, { getKeyById: () => Promise.reject(boom) }),
        Messages.FAILED_TO_GET_ENCRYPTION_KEY,
        { cause: boom, kid },
      ],
      [() => decryptJwe(jwe, holding()), Messages.FAILED_TO_GET_ENCRYPTION_KEY, { kid }],
      [
        () => decryptJwe(jwe, holding(securityKey(kid, PARTNER_STANDBY, "private"))),
        Messages.FAILED_TO_DECRYPT,
        { kid, cause: expect.any(Error) },
      ],
      [
        () => decryptJwe(weakJwe(), holding(securityKey(kid, WEAK, "private"))),
        Messages.FAILED_TO_DECRYPT,
        { cause: expect.objectContaining({ message: expect.stringMatching(/2048/) }) },
      ],
      [() => decryptJwe(anyArg(42), decryption), Messages.FAILED_TO_PARSE_PAYLOAD, {}],
    ];
    const notUtf8 = await new CompactEncrypt(new Uint8Array([0x61, 0xff]))
      .setProtectedHeader({ alg: "RSA-OAEP-256", enc: "A256GCM", kid })
      .encrypt(PARTNER_ENCRYPTION.publicKey);
    cases.push([
      () => decryptJwe(notUtf8, decryption),
      Messages.FAILED_TO_PARSE_PAYLOAD,
      { cause: expect.any(TypeError), kid },
    ]);
    for (const [p, message, more] of cases)
      expect(await rejection(p())).toMatchObject({ constructor: LPGEncryptionError, message, ...more });
  });

  it("verification key failures, a malformed JWS, and Nimbus's 20,000-character header limit (UTF-16 units)", async () => {
    const jws = await tkzSign("x", securityKey("amazon-signing", AMAZON, "private"));
    const boom = new Error("boom");
    const failedLookup = await rejection(verifyJws(jws, { getKeyById: () => Promise.reject(boom) }));
    expect(failedLookup).toMatchObject({
      constructor: LPGSignatureError,
      message: Messages.FAILED_TO_GET_VERIFICATION_KEY,
      cause: boom,
      kid: "amazon-signing",
    });
    expect(await rejection(verifyJws(jws, holding()))).toMatchObject({
      constructor: LPGSignatureError,
      message: Messages.FAILED_TO_GET_VERIFICATION_KEY,
    });
    const weak = await rejection(verifyJws(weakJws(), holding(securityKey("weak", WEAK, "public"))));
    expect(weak).toMatchObject({
      message: Messages.FAILED_TO_VERIFY,
      cause: expect.objectContaining({ message: expect.stringMatching(/2048/) }),
    });
    for (const bad of [null, "a.b", `${jws}.x`]) {
      expect(await rejection(verifyJws(anyArg(bad), verification))).toMatchObject({
        constructor: LPGEncryptionError,
        message: Messages.FAILED_TO_PARSE_PAYLOAD,
      });
    }
    /** A JWS whose header is exactly `units` UTF-16 units long, padded with `fill` (and "x" for any odd unit). */
    const sized = async (units: number, fill: string) => {
      const header = { alg: "RS256", kid: "amazon-signing", pad: "" };
      const room = units - JSON.stringify(header).length;
      header.pad = fill.repeat(Math.floor(room / fill.length)) + "x".repeat(room % fill.length);
      expect(JSON.stringify(header).length).toBe(units);
      return new CompactSign(new TextEncoder().encode('{"payload":"ok"}'))
        .setProtectedHeader(header)
        .sign(AMAZON.privateKey);
    };
    // Against Java's verdicts (headerLimit) at 20,000 and 20,001 characters; "é" is two UTF-8 bytes, an emoji two
    // UTF-16 units. The payloads differ ("ok" here), so only the verdict is compared.
    for (const fill of ["x", "é", "\u{1F600}"]) {
      expect(await outcome(verifyJws(await sized(20_000, fill), verification).then(claimsPayload))).toEqual({
        payload: "ok",
      });
      expect("payload" in V.headerLimit["20000"]).toBe(true);
    }
    for (const fill of ["x", "\u{1F600}"]) {
      const header = await sized(20_001, fill); // fewer code points than units with the emoji
      expect(await outcome(verifyJws(header, verification).then(claimsPayload))).toEqual(V.headerLimit.ts20001);
    }
  });

  it("TKZ: an RS256 JWS {kid, alg} over {payload} in a JWE to the given key", async () => {
    const jwe = await tkzSignAndEncrypt(
      "p",
      securityKey("partner-encryption", PARTNER_SIGNING, "private"),
      securityKey("tkz", AMAZON, "public"),
    );
    const { plaintext, protectedHeader } = await compactDecrypt(jwe, AMAZON.privateKey);
    expect(protectedHeader.kid).toBe("tkz");
    const { payload, protectedHeader: h } = await compactVerify(
      new TextDecoder().decode(plaintext),
      PARTNER_SIGNING.publicKey,
    );
    expect([Object.keys(h), h.kid, h.alg, new TextDecoder().decode(payload)]).toEqual([
      ["kid", "alg"],
      "partner-encryption",
      "RS256",
      '{"payload":"p"}',
    ]);
  });
});

describe("loading jose", () => {
  it("a jose that cannot be loaded is its own error, not a signing, encryption, decryption or verification failure", async () => {
    const jws = await tkzSign("x", securityKey("amazon-signing", AMAZON, "private"));
    const jwe = await encryptJws(jws, securityKey("partner-encryption", PARTNER_ENCRYPTION, "public"));
    vi.resetModules();
    vi.doMock("jose", () => {
      throw new Error("jose is not installed");
    });
    try {
      const fresh = await import("../src/jose/envelope.js");
      const key = securityKey("k", PARTNER_SIGNING, "private");
      const decryption = holding(securityKey("partner-encryption", PARTNER_ENCRYPTION, "private"));
      for (const call of [
        () => fresh.signPs256("x", key),
        () => fresh.encryptJws(jws, securityKey("k", AMAZON, "public")),
        () => fresh.decryptJwe(jwe, decryption),
        () => fresh.verifyJws(jws, holding(securityKey("amazon-signing", AMAZON, "public"))),
      ]) {
        // vitest wraps the factory's error in its own, with the original as the cause.
        const e = await rejection(call());
        // LPGError's instanceof also accepts a Symbol.for brand, so this holds across module copies.
        expect(e).not.toBeInstanceOf(LPGError);
        expect(String((e.cause as Error | undefined)?.message ?? e.message)).toMatch(
          /jose is not installed|mocking a module/,
        );
      }
    } finally {
      vi.doUnmock("jose");
      vi.resetModules();
    }
  });

  it("a failed load is not kept: the calls waiting on it get its error, the next call loads jose and works", async () => {
    const jws = await tkzSign("x", securityKey("amazon-signing", AMAZON, "private"));
    let loads = 0;
    vi.resetModules();
    vi.doMock("jose", async (importOriginal) => {
      if (++loads === 1) throw new Error("jose is not installed");
      return importOriginal();
    });
    try {
      const fresh = await import("../src/jose/envelope.js");
      const [first, waiting] = [fresh.loadJose(), fresh.loadJose()];
      expect(waiting).toBe(first);
      for (const p of [first, waiting]) {
        const e = await rejection(p); // vitest wraps the factory's error, with the original as the cause
        expect(String((e.cause as Error | undefined)?.message ?? e.message)).toMatch(/jose is not installed/);
      }
      const verification = holding(securityKey("amazon-signing", AMAZON, "public"));
      expect(fresh.claimsPayload(await fresh.verifyJws(jws, verification))).toBe("x");
      expect(fresh.claimsPayload(await fresh.verifyJws(jws, verification))).toBe("x");
      // A successful load is kept: later calls get the same promise.
      const loaded = fresh.loadJose();
      await loaded;
      expect(fresh.loadJose()).toBe(loaded);
      expect(loads).toBe(2); // the mock's factory ran for the failed import and for the one retry
    } finally {
      vi.doUnmock("jose");
      vi.resetModules();
    }
  });

  it("the CommonJS build signs and verifies with require(esm) turned off (npm test builds dist/ first)", () => {
    const script = `
      const { tkzSign, verifyJws, claimsPayload } = require(${JSON.stringify(join(import.meta.dirname, "../dist/cjs/jose/envelope.js"))});
      const { generateKeyPairSync } = require("node:crypto");
      const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      tkzSign("cjs", { keyId: "k", type: "private", key: privateKey })
        .then((jws) => verifyJws(jws, { getKeyById: async () => ({ keyId: "k", type: "public", key: publicKey }) }))
        .then((claims) => process.stdout.write(claimsPayload(claims)));`;
    expect(
      execFileSync(process.execPath, ["--no-experimental-require-module", "-e", script], { encoding: "utf8" }),
    ).toBe("cjs");
  });
});
