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
 * The Java SDK's message classes for Lending Partner Gateway (LPG) messages (src/security/message.ts). Java
 * expectations: test/vectors/message.json (recorded from the Java SDK's encryptBankAccountNumber: the JWE header it
 * writes for each public test key, and TkzMessageHandler's refusal) and the Java-made JWSs of
 * test/vectors/envelope.json. Ports the class-level cases of Java's LPGMessageEncrypterTest, LPGMessageDecrypterTest,
 * LPGMessageSignerAndVerifierTest, LPGMessageHandlerTest and TkzMessageHandlerTest; the rest is a round trip with
 * fresh keys.
 */
import { compactDecrypt, decodeProtectedHeader } from "jose";
import { describe, expect, it, vi } from "vitest";
import { LPGEncryptionError, LPGKeyError, LPGSignatureError, Messages } from "../src/errors/errors.js";
import { StringSecurityKeyProvider } from "../src/keys/keys.js";
import {
  encryptBankAccountNumber,
  LPGMessageDecrypter,
  LPGMessageEncrypter,
  LPGMessageHandler,
  LPGMessageSignerAndVerifier,
  type MessageDecrypter,
  type MessageSignerAndVerifier,
  TkzMessageHandler,
} from "../src/security/message.js";
import { anyArg, notNull, rejection } from "./setup/assert.js";
import { ecPair, holding, javaPublicPem, rsaPair, securityKey, type TestPair } from "./setup/keys.js";
import { readVectors } from "./setup/vectors.js";

const V = readVectors<{
  javaTkz: { error: string; message: string };
  bank: { key: string; javaHeader: string; ts?: { error: string; message: string } }[];
}>("message.json");
const TOKENS = readVectors<{ javaTokens: { op: string; payload: string; jws: string }[] }>("envelope.json").javaTokens;
const headerText = (jwe: string) => Buffer.from(jwe.split(".")[0], "base64url").toString();

const BANK_KEY = rsaPair();
const PARTNER_SIGNING = rsaPair();
const PARTNER_ENCRYPTION = rsaPair();
const AMAZON_SIGNING = rsaPair();
const AMAZON_ENCRYPTION = rsaPair();
const pub = (kid: string, p: TestPair) => securityKey(kid, p, "public");
const priv = (kid: string, p: TestPair) => securityKey(kid, p, "private");

describe("encryptBankAccountNumber (lender bank-account onboarding)", () => {
  it.each(V.bank.map((r) => [r.key, r] as const))("%s: Java's JWE header, byte for byte", async (name, r) => {
    const pem = javaPublicPem(name);
    const key = (await new StringSecurityKeyProvider(pem, "ignored-kid").getKeyById(undefined, "public"))!;
    if (r.ts) {
      const e = await rejection(encryptBankAccountNumber(pem, "123456789"));
      expect(e).toMatchObject({
        constructor: LPGEncryptionError,
        message: r.ts.message,
        cause: expect.objectContaining({ message: expect.stringMatching(/2048/) }),
      });
      return;
    }
    expect(headerText(await encryptBankAccountNumber(pem, "123456789"))).toBe(r.javaHeader);
    expect(headerText(await new LPGMessageEncrypter(key).encryptBankAccountNumber("123456789"))).toBe(r.javaHeader);
    expect(
      headerText(
        await new LPGMessageHandler(new LPGMessageEncrypter(key), null, null).encryptBankAccountNumber("123456789"),
      ),
    ).toBe(r.javaHeader);
  });

  it("TkzMessageHandler refuses it, as Java does", async () => {
    const tkz = new TkzMessageHandler(new LPGMessageEncrypter(pub("k", BANK_KEY)), null, null);
    expect(await rejection(tkz.encryptBankAccountNumber("123456789"))).toMatchObject({
      constructor: LPGEncryptionError,
      message: V.javaTkz.message,
    });
  });

  it("encrypts the account number's Java UTF-8 bytes exactly as given (not trimmed; a lone surrogate is '?')", async () => {
    for (const bankKey of [BANK_KEY.publicPem, BANK_KEY.publicKey]) {
      const { plaintext, protectedHeader } = await compactDecrypt(
        await encryptBankAccountNumber(bankKey, " 0012 3\uD800 "),
        BANK_KEY.privateKey,
      );
      expect(Buffer.from(plaintext).toString()).toBe(" 0012 3? ");
      expect(Object.keys(protectedHeader)).toEqual(["x5t#S256", "kid", "enc", "alg"]);
    }
  });

  it("refuses bad arguments and keys: TypeError, LPGKeyError, or LPGEncryptionError for a short key or a failed encryption", async () => {
    expect(await rejection(encryptBankAccountNumber(BANK_KEY.publicPem, anyArg(null)))).toEqual(
      notNull("bankAccountNumber"),
    );
    expect(await rejection(encryptBankAccountNumber(BANK_KEY.publicPem, anyArg(123456789)))).toEqual(
      new TypeError("bankAccountNumber must be a string"),
    );
    expect(await rejection(encryptBankAccountNumber(anyArg(undefined), "1"))).toEqual(notNull("amazonPublicKey"));
    expect(await rejection(encryptBankAccountNumber(anyArg(Buffer.from(BANK_KEY.publicPem)), "1"))).toEqual(
      new TypeError("amazonPublicKey must be PEM text (BEGIN PUBLIC KEY) or a KeyObject"),
    );
    expect(await rejection(encryptBankAccountNumber(BANK_KEY.privateKey, "1"))).toEqual(
      new LPGKeyError("Invalid key: a private key where a public key is expected"),
    );
    expect(await rejection(encryptBankAccountNumber(ecPair().publicKey, "1"))).toEqual(
      new LPGKeyError("Invalid key: not an RSA key"),
    );
    expect(await rejection(encryptBankAccountNumber(BANK_KEY.publicPem + "\n".repeat(8192), "1"))).toEqual(
      new LPGKeyError(Messages.KEY_TOO_LARGE),
    );
    expect(await rejection(encryptBankAccountNumber(rsaPair(1024).publicKey, "1"))).toMatchObject({
      message: Messages.UNABLE_TO_PERFORM_ENCRYPTION,
    });
  });

  it("any failure inside the encryption is 'Unable to perform encryption' with the cause", async () => {
    const broken = new Error("encryption failed");
    vi.resetModules();
    vi.doMock("jose", () => ({
      CompactEncrypt: class {
        setProtectedHeader() {
          return this;
        }
        encrypt() {
          return Promise.reject(broken);
        }
      },
    }));
    try {
      const fresh = await import("../src/security/message.js");
      const e = await rejection(fresh.encryptBankAccountNumber(BANK_KEY.publicKey, "1"));
      // The fresh module's class: LPGError's instanceof also accepts a Symbol.for brand, across module copies.
      expect(e).toBeInstanceOf(LPGEncryptionError);
      expect(e).toMatchObject({ message: Messages.UNABLE_TO_PERFORM_ENCRYPTION, cause: broken });
    } finally {
      vi.doUnmock("jose");
      vi.resetModules();
    }
  });
});

describe("LPGMessageEncrypter and LPGMessageDecrypter", () => {
  it("encrypt: a JWE (cty JWT, the key's kid) around a JWS; decrypt returns the JWS", async () => {
    const jwe = await new LPGMessageEncrypter(pub("partner-encryption", PARTNER_ENCRYPTION)).encrypt("a.b.c");
    expect(decodeProtectedHeader(jwe)).toEqual({
      alg: "RSA-OAEP-256",
      enc: "A256GCM",
      cty: "JWT",
      kid: "partner-encryption",
    });
    expect(await new LPGMessageDecrypter(holding(priv("partner-encryption", PARTNER_ENCRYPTION))).decrypt(jwe)).toBe(
      "a.b.c",
    );
  });

  it("null checks name the argument or the missing part; encrypt takes only a JWS", async () => {
    const enc = new LPGMessageEncrypter(pub("k", PARTNER_ENCRYPTION));
    expect(await rejection(enc.encrypt(anyArg(null)))).toEqual(notNull("signedJWT"));
    expect(await rejection(enc.encrypt("a.b"))).toEqual(new TypeError("signedJWT must be a JWS compact serialisation"));
    expect(await rejection(enc.encryptBankAccountNumber(anyArg(null)))).toEqual(notNull("bankAccountNumber"));
    expect(await rejection(new LPGMessageEncrypter(null).encrypt("a.b.c"))).toEqual(notNull("encryptionKey"));
    expect(await rejection(new LPGMessageEncrypter(undefined).encryptBankAccountNumber("1"))).toEqual(
      notNull("encryptionKey"),
    );
    expect(await rejection(new LPGMessageEncrypter(null).encryptBankAccountNumber(anyArg(null)))).toEqual(
      notNull("bankAccountNumber"),
    ); // argument first, as Java
    expect(await rejection(new LPGMessageDecrypter(holding()).decrypt(anyArg(undefined)))).toEqual(notNull("payload"));
  });

  it("a null key provider fails as Java's does: after the header checks, as the envelope's key lookup error", async () => {
    const jwe = await new LPGMessageEncrypter(pub("partner-encryption", PARTNER_ENCRYPTION)).encrypt("a.b.c");
    const e = await rejection(new LPGMessageDecrypter(null).decrypt(jwe));
    expect(e).toMatchObject({
      constructor: LPGEncryptionError,
      message: Messages.FAILED_TO_GET_ENCRYPTION_KEY,
      cause: new TypeError("keyProvider is null"),
    });
    expect(await rejection(new LPGMessageDecrypter(null).decrypt("not a jwe"))).toMatchObject({
      message: Messages.FAILED_TO_PARSE_PAYLOAD,
    });
  });
});

describe("LPGMessageSignerAndVerifier", () => {
  it.each(TOKENS.map((t) => [`${t.op} ${JSON.stringify(t.payload)}`, t] as const))(
    "verifies Java's %s; a forged signature fails",
    async (_, t) => {
      const signer = t.op === "sign" ? "partner-encryption" : "partner-signing";
      const sv = new LPGMessageSignerAndVerifier(new StringSecurityKeyProvider(javaPublicPem(signer), signer), null);
      await sv.verify(t.jws);
      const forged = t.jws.slice(0, -4) + (t.jws.endsWith("AAAA") ? "BBBB" : "AAAA");
      expect(await rejection(sv.verify(forged))).toMatchObject({
        constructor: LPGSignatureError,
        message: Messages.FAILED_TO_VERIFY,
      });
    },
  );

  it("signWithPsa is the request JWS (PS256, typ), sign the TKZ JWS (RS256 {kid, alg}); both verify; nulls named", async () => {
    const sv = new LPGMessageSignerAndVerifier(holding(pub("s", PARTNER_SIGNING)), priv("s", PARTNER_SIGNING));
    const psa = await sv.signWithPsa("p");
    expect(decodeProtectedHeader(psa)).toEqual({ alg: "PS256", typ: "lpg-req+jwt", kid: "s" });
    const tkz = await sv.sign("p");
    expect(decodeProtectedHeader(tkz)).toEqual({ kid: "s", alg: "RS256" });
    for (const jws of [psa, tkz]) await sv.verify(jws);
    const empty = new LPGMessageSignerAndVerifier(undefined, null);
    expect(await rejection(empty.signWithPsa("p"))).toEqual(notNull("signingKey"));
    expect(await rejection(empty.sign("p"))).toEqual(notNull("signingKey"));
    const noProvider = await rejection(empty.verify(psa));
    expect(noProvider).toMatchObject({
      constructor: LPGSignatureError,
      message: Messages.FAILED_TO_GET_VERIFICATION_KEY,
      cause: new TypeError("keyProvider is null"),
    });
    expect(await rejection(sv.sign(anyArg(null)))).toEqual(notNull("payload"));
    expect(await rejection(sv.verify(anyArg(null)))).toEqual(notNull("signedJWT"));
  });
});

describe("LPGMessageHandler and TkzMessageHandler", () => {
  it.each(TOKENS.map((t) => [`${t.op} ${JSON.stringify(t.payload)}`, t] as const))(
    "open Java's %s JWS: the payload claim, as Java sends it",
    async (_, t) => {
      const signer = t.op === "sign" ? "partner-encryption" : "partner-signing";
      const H = t.op === "sign" ? TkzMessageHandler : LPGMessageHandler;
      const dec: MessageDecrypter = { decrypt: async () => t.jws };
      const handler = new H(
        null,
        dec,
        new LPGMessageSignerAndVerifier(new StringSecurityKeyProvider(javaPublicPem(signer), signer), null),
      );
      expect(await handler.decryptAndVerify("the JWE")).toBe(t.payload.replace(/\p{Surrogate}/gu, "?"));
    },
  );

  // The partner's side and the Lending Partner Gateway (LPG) side of one exchange, each built from the Java classes.
  const side = (H: typeof LPGMessageHandler | typeof TkzMessageHandler, partner: boolean) =>
    new H(
      new LPGMessageEncrypter(
        partner ? pub("amazon-encryption", AMAZON_ENCRYPTION) : pub("partner-encryption", PARTNER_ENCRYPTION),
      ),
      new LPGMessageDecrypter(
        holding(
          partner ? priv("partner-encryption", PARTNER_ENCRYPTION) : priv("amazon-encryption", AMAZON_ENCRYPTION),
        ),
      ),
      new LPGMessageSignerAndVerifier(
        holding(partner ? pub("amazon-signing", AMAZON_SIGNING) : pub("partner-signing", PARTNER_SIGNING)),
        partner ? priv("partner-signing", PARTNER_SIGNING) : priv("amazon-signing", AMAZON_SIGNING),
      ),
    );

  it.each([
    ["LPGMessageHandler", LPGMessageHandler, "PS256"],
    ["TkzMessageHandler", TkzMessageHandler, "RS256"],
  ] as const)("%s: signAndEncrypt (%s) and decryptAndVerify are each other's inverse", async (_, H, alg) => {
    const request = await side(H, true).signAndEncrypt('{"q":1}');
    const { plaintext } = await compactDecrypt(request, AMAZON_ENCRYPTION.privateKey);
    expect(decodeProtectedHeader(new TextDecoder().decode(plaintext)).alg).toBe(alg);
    expect(await side(H, false).decryptAndVerify(request)).toBe('{"q":1}');
    expect(await side(H, true).decryptAndVerify(await side(H, false).signAndEncrypt("é"))).toBe("é");
  });

  it("decryptAndVerify takes the payload claim from the JWS the decrypter returns, after the verifier accepts it", async () => {
    const claims = Buffer.from('{"payload":"from claims"}').toString("base64url");
    const dec: MessageDecrypter = { decrypt: async () => `h.${claims}.s` };
    const calls: string[] = [];
    const sv: MessageSignerAndVerifier = {
      signWithPsa: async () => "",
      sign: async () => "",
      verify: async (j) => void calls.push(j),
    };
    expect(await new LPGMessageHandler(null, dec, sv).decryptAndVerify("x")).toBe("from claims");
    expect(calls).toEqual([`h.${claims}.s`]);
    const refusing: MessageSignerAndVerifier = {
      ...sv,
      verify: () => Promise.reject(new LPGSignatureError(Messages.FAILED_TO_VERIFY)),
    };
    expect(await rejection(new TkzMessageHandler(null, dec, refusing).decryptAndVerify("x"))).toMatchObject({
      message: Messages.FAILED_TO_VERIFY,
    });
    const noDots: MessageDecrypter = { decrypt: async () => "not-a-jws" };
    const malformed = await rejection(new LPGMessageHandler(null, noDots, sv).decryptAndVerify("x"));
    expect(malformed).toMatchObject({ constructor: LPGEncryptionError, message: Messages.FAILED_TO_PARSE_PAYLOAD });
    const notText: MessageDecrypter = { decrypt: async () => anyArg({ jws: "h.c.s" }) };
    expect(await rejection(new LPGMessageHandler(null, notText, sv).decryptAndVerify("x"))).toEqual(
      new TypeError("messageDecrypter.decrypt must return a string"),
    );
    expect(calls).toHaveLength(2); // the verifier never saw the non-string
  });

  it("with the SDK's own verifier the payload comes from the claims bytes it verified, not by decoding the JWS again", async () => {
    // jose is mocked so that compactVerify returns claims different from the JWS's own claims segment; this shows
    // which source each path reads.
    vi.resetModules();
    vi.doMock("jose", async (importOriginal) => {
      const real = await importOriginal<typeof import("jose")>();
      const verified = new TextEncoder().encode('{"payload":"verified bytes"}');
      return {
        ...real,
        compactVerify: async (...a: Parameters<typeof real.compactVerify>) => ({
          ...(await real.compactVerify(...a)),
          payload: verified,
        }),
      };
    });
    try {
      const fresh = await import("../src/security/message.js");
      const own = new fresh.LPGMessageSignerAndVerifier(holding(pub("s", PARTNER_SIGNING)), priv("s", PARTNER_SIGNING));
      const jws = await own.sign("segment text");
      const handler = (sv: MessageSignerAndVerifier) =>
        new fresh.TkzMessageHandler(null, { decrypt: async () => `\u0001${jws}\n` }, sv);
      expect(await handler(own).decryptAndVerify("x")).toBe("verified bytes");
      class Subclass extends fresh.LPGMessageSignerAndVerifier {}
      expect(await handler(new Subclass(holding(pub("s", PARTNER_SIGNING)), null)).decryptAndVerify("x")).toBe(
        "verified bytes",
      );
      // Any other verifier keeps the public contract (verify returns nothing): the claims are read from the JWS.
      class Overriding extends fresh.LPGMessageSignerAndVerifier {
        override async verify(signedJwt: string) {
          await super.verify(signedJwt);
        }
      }
      const partner: MessageSignerAndVerifier = {
        signWithPsa: async () => "",
        sign: async () => "",
        verify: (j) => own.verify(j),
      };
      const lookalike = Object.assign(Object.create(fresh.LPGMessageSignerAndVerifier.prototype), {
        verify: own.verify.bind(own),
      });
      for (const sv of [new Overriding(holding(pub("s", PARTNER_SIGNING)), null), partner, lookalike]) {
        expect(await handler(sv).decryptAndVerify("x")).toBe("segment text");
      }
      // Built from the prototype without the constructor (no private state): the handler fails with a TypeError, as it
      // always did, and returns no payload. (The compiler requires the brand check that keeps it off the internal
      // path.)
      const unconstructed = Object.create(fresh.LPGMessageSignerAndVerifier.prototype) as MessageSignerAndVerifier;
      expect(await rejection(handler(unconstructed).decryptAndVerify("x"))).toBeInstanceOf(TypeError);
      // A verifier that is not an object (possible from plain JavaScript) fails on its missing verify, as before.
      expect(await rejection(handler(anyArg(42)).decryptAndVerify("x"))).toMatchObject({
        constructor: TypeError,
        message: expect.stringMatching(/verify is not a function/),
      });
      const unverified = await rejection(
        handler(new fresh.LPGMessageSignerAndVerifier(holding(pub("s", AMAZON_SIGNING)), null)).decryptAndVerify("x"),
      );
      expect(unverified).toMatchObject({ message: Messages.FAILED_TO_VERIFY });
    } finally {
      vi.doUnmock("jose");
      vi.resetModules();
    }
  });

  it("a part a flow needs but was given as null is a TypeError naming it", async () => {
    for (const H of [LPGMessageHandler, TkzMessageHandler]) {
      const none = new H(null, undefined, null);
      expect(await rejection(none.signAndEncrypt("p"))).toEqual(notNull("messageSignerAndVerifier"));
      expect(await rejection(none.decryptAndVerify("p"))).toEqual(notNull("messageDecrypter"));
      const decryptsOnly = new H(
        null,
        new LPGMessageDecrypter(holding(priv("partner-encryption", PARTNER_ENCRYPTION))),
        null,
      );
      expect(await rejection(decryptsOnly.decryptAndVerify(await side(H, false).signAndEncrypt("p")))).toEqual(
        notNull("messageSignerAndVerifier"),
      );
      const noEncrypter = new H(null, null, new LPGMessageSignerAndVerifier(null, priv("s", PARTNER_SIGNING)));
      expect(await rejection(noEncrypter.signAndEncrypt("p"))).toEqual(notNull("messageEncrypter"));
    }
    expect(await rejection(new LPGMessageHandler(null, null, null).encryptBankAccountNumber("1"))).toEqual(
      notNull("messageEncrypter"),
    );
  });
});
