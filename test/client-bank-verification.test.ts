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
 * The client's bank account verification (src/client/client.ts, bank verification) against the fake gateway: the
 * verification key (its secret opened locally from Amazon's envelope, signed with Amazon's verification key, and
 * never printed), the four overloads of verifyBankAccount and verifyWithLockAndConfirm, and the secure hash: the
 * HMAC-SHA256 of the account number (or `routing::account`) under the secret, RS256-signed with the partner's
 * encryption key and encrypted to Amazon's verification key (the bank account verification service accepts only
 * RS256). The Amazon side uses jose directly.
 */
import { createHmac, createPublicKey } from "node:crypto";
import { inspect } from "node:util";
import { CompactEncrypt, CompactSign, compactDecrypt, compactVerify } from "jose";
import { describe, expect, it } from "vitest";
import {
  LPGEncryptionError,
  LPGInvalidRequestError,
  LPGKeyError,
  LPGSignatureError,
  Messages,
} from "../src/errors/errors.js";
import { StringSecurityKeyProvider } from "../src/keys/keys.js";
import type { VerificationKey } from "../src/model/models.js";
import { anyArg, notNull, rejection } from "./setup/assert.js";
import { FakeGateway } from "./setup/fake-gateway.js";
import { rsaPair } from "./setup/keys.js";
import { readVectors } from "./setup/vectors.js";

const VERIFICATION = rsaPair();
const SECRET = Buffer.from("0123456789abcdef0123456789abcdef");
const keyFor = (secret: string): VerificationKey => ({ secretKey: secret, verificationPayload: "payload-1" });

/** A gateway whose client has Amazon's verification public key configured. */
function gateway(): { g: FakeGateway; client: () => ReturnType<FakeGateway["client"]> } {
  const g = new FakeGateway();
  const security = {
    ...g.config().security,
    verificationPublicKeyProvider: new StringSecurityKeyProvider(VERIFICATION.publicPem, "verification"),
  };
  return { g, client: () => g.client({}, { security }) };
}

/** Amazon's answer to GET .../verify: the secret, signed with the verification key, encrypted to the partner. */
async function verifyKeyResponse(g: FakeGateway, secret = SECRET.toString("base64")): Promise<string> {
  const jws = await new CompactSign(new TextEncoder().encode(JSON.stringify({ payload: secret })))
    .setProtectedHeader({ alg: "RS256", kid: "verification" })
    .sign(VERIFICATION.privateKey);
  const jwe = await new CompactEncrypt(new TextEncoder().encode(jws))
    .setProtectedHeader({ alg: "RSA-OAEP-256", enc: "A256GCM", kid: "partner-encryption" })
    .encrypt(g.parties.partnerEncryption.publicKey);
  return JSON.stringify({ encryptedSecretKey: jwe, verificationPayload: "payload-1" });
}

/** The HMAC inside a request's secureHash: decrypted with the verification key, RS256 verified with the partner's encryption key. */
async function hmacOf(g: FakeGateway, secureHash: string): Promise<string> {
  const { plaintext } = await compactDecrypt(secureHash, VERIFICATION.privateKey);
  const v = await compactVerify(
    new TextDecoder().decode(plaintext),
    createPublicKey(g.parties.partnerEncryption.publicPem),
    { algorithms: ["RS256"] },
  );
  expect(v.protectedHeader).toMatchObject({ alg: "RS256", kid: "partner-encryption" });
  return String((JSON.parse(new TextDecoder().decode(v.payload)) as { payload: unknown }).payload);
}
const hmac = (content: string) => createHmac("sha256", SECRET).update(content, "utf8").digest("base64");

describe("getVerificationKey", () => {
  it("GET /v1.1/applications/:id/verify; the secret opened locally; readable, but never printed or serialised", async () => {
    const { g, client } = gateway();
    g.on("GET", "/v1.1/applications/a1/verify", { json: await verifyKeyResponse(g) });
    const key = await (await client()).getVerificationKey("a1");
    expect([key.secretKey, key.verificationPayload]).toEqual([SECRET.toString("base64"), "payload-1"]);
    expect(JSON.stringify(key)).toBe('{"secretKey":"[REDACTED]","verificationPayload":"[REDACTED]"}');
    expect(inspect(key)).toBe("VerificationKey { secretKey: [REDACTED], verificationPayload: [REDACTED] }");
    expect(String(key)).toBe("[object VerificationKey]");
    expect(g.seen.map((s) => `${s.method} ${s.path} ${s.body}`)).toEqual([
      "GET /v1.1/applications/a1/verify undefined",
    ]);
  });

  it("a response without the encrypted key: LPGEncryptionError; no verification payload: none on the key", async () => {
    const { g, client } = gateway();
    const withoutPayload = JSON.stringify({
      encryptedSecretKey: JSON.parse(await verifyKeyResponse(g)).encryptedSecretKey,
    });
    g.on("GET", "/v1.1/applications/a1/verify", { json: "{}" }, { json: withoutPayload });
    const c = await client();
    const e = await rejection(c.getVerificationKey("a1"));
    expect([e.constructor, e.message]).toEqual([LPGEncryptionError, Messages.FAILED_TO_PARSE_PAYLOAD]);
    expect("verificationPayload" in (await c.getVerificationKey("a1"))).toBe(false);
  });

  it("without a verification key configured: LPGKeyError before sending", async () => {
    const g = new FakeGateway();
    const e = await rejection((await g.client()).getVerificationKey("a1"));
    expect([e.constructor, e.message, g.seen.length]).toEqual([
      LPGKeyError,
      "No verification public key provider is configured",
      0,
    ]);
  });
});

describe("the secure hash, against the values the Java SDK sent (test/vectors/bank-verification.json)", () => {
  interface Row {
    method: "verifyBankAccount" | "verifyWithLockAndConfirm";
    secretKey: string;
    routingNumber?: string;
    accountNumber: string;
    hmacInput: string;
    verificationType: string;
    secureHashPayload: string;
  }
  const { rows } = readVectors<{ rows: Row[] }>("bank-verification.json");
  const path = { verifyBankAccount: "verify", verifyWithLockAndConfirm: "verifyWithLockandConfirm" } as const;

  it.each(rows.map((row) => [`${row.method} ${row.hmacInput}`, row] as const))(
    "%s: the HMAC (Base64 of HMAC-SHA256 under the Base64-decoded secret) and the type equal Java's",
    async (_, row) => {
      const { g, client } = gateway();
      g.on("POST", `/v1.1/applications/a1/${path[row.method]}`, { json: '{"isMatch":true}' });
      const c = await client();
      const call = c[row.method].bind(c) as (...a: unknown[]) => Promise<boolean>;
      const numbers = row.routingNumber === undefined ? [row.accountNumber] : [row.routingNumber, row.accountNumber];
      // The row is consistent: its input is the numbers as Java joins them, and Java's hash is the HMAC of that input.
      expect(numbers.join("::")).toBe(row.hmacInput);
      expect(
        createHmac("sha256", Buffer.from(row.secretKey, "base64")).update(row.hmacInput, "utf8").digest("base64"),
      ).toBe(row.secureHashPayload);
      expect(await call(keyFor(row.secretKey), "a1", ...numbers)).toBe(true);
      const [sent] = g.payloads() as { secureHash: string; verificationType: string }[];
      expect([await hmacOf(g, sent!.secureHash), sent!.verificationType]).toEqual([
        row.secureHashPayload,
        row.verificationType,
      ]);
    },
  );
});

describe("verifyBankAccount and verifyWithLockAndConfirm", () => {
  const routes = {
    verifyBankAccount: "/v1.1/applications/a1/verify",
    verifyWithLockAndConfirm: "/v1.1/applications/a1/verifyWithLockandConfirm",
  } as const;

  for (const method of ["verifyBankAccount", "verifyWithLockAndConfirm"] as const) {
    it(`${method} with a key: POST the HMAC of the account number (or routing::account) and the payload; true only for isMatch true`, async () => {
      const { g, client } = gateway();
      g.on("POST", routes[method], { json: '{"isMatch":true}' }, { json: '{"isMatch":false}' }, { json: "{}" });
      const c = await client();
      const call = c[method].bind(c) as (...a: unknown[]) => Promise<boolean>;
      expect(await call(keyFor(SECRET.toString("base64")), "a1", "000123456789")).toBe(true);
      expect(await call(keyFor(SECRET.toString("base64").replace(/=+$/, "")), "a1", "021000021", "000123456789")).toBe(
        false,
      );
      expect(await call(keyFor(SECRET.toString("base64")), "a1", "x")).toBe(false);
      const sent = g.payloads() as { secureHash: string; verificationPayload: string; verificationType: string }[];
      expect(sent.map((s) => [s.verificationPayload, s.verificationType])).toEqual([
        ["payload-1", "BANK_ACCOUNT_NUMBER"],
        ["payload-1", "BANK_IDENTIFIER::BANK_ACCOUNT_NUMBER"], // the wire text of Java VerificationType.BANK_ACCOUNT_NUMBER_WITH_ROUTING_NUMBER
        ["payload-1", "BANK_ACCOUNT_NUMBER"],
      ]);
      expect(await hmacOf(g, sent[0].secureHash)).toBe(hmac("000123456789"));
      expect(await hmacOf(g, sent[1].secureHash)).toBe(hmac("021000021::000123456789"));
    });
  }

  it("the key getVerificationKey returns verifies as given (its redacting prototype is still a model object)", async () => {
    const { g, client } = gateway();
    g.on("GET", "/v1.1/applications/a1/verify", { json: await verifyKeyResponse(g) }).on(
      "POST",
      "/v1.1/applications/a1/verify",
      { json: '{"isMatch":true}' },
    );
    const c = await client();
    expect(await c.verifyBankAccount(await c.getVerificationKey("a1"), "a1", "000123456789")).toBe(true);
    expect(await hmacOf(g, (g.payloads()[1] as { secureHash: string }).secureHash)).toBe(hmac("000123456789"));
  });

  it("a secret signed with a key other than Amazon's verification key is refused (LPGSignatureError)", async () => {
    const { g, client } = gateway();
    const other = rsaPair();
    const jws = await new CompactSign(new TextEncoder().encode(JSON.stringify({ payload: SECRET.toString("base64") })))
      .setProtectedHeader({ alg: "RS256", kid: "verification" })
      .sign(other.privateKey);
    const jwe = await new CompactEncrypt(new TextEncoder().encode(jws))
      .setProtectedHeader({ alg: "RSA-OAEP-256", enc: "A256GCM", kid: "partner-encryption" })
      .encrypt(g.parties.partnerEncryption.publicKey);
    g.on("GET", "/v1.1/applications/a1/verify", {
      json: JSON.stringify({ encryptedSecretKey: jwe, verificationPayload: "p" }),
    });
    expect(await rejection((await client()).getVerificationKey("a1"))).toBeInstanceOf(LPGSignatureError);
  });

  it("verifyBankAccount without a key: gets it, then sends its own verification payload", async () => {
    const { g, client } = gateway();
    g.on("GET", "/v1.1/applications/a1/verify", { json: await verifyKeyResponse(g) }).on(
      "POST",
      "/v1.1/applications/a1/verify",
      { json: '{"isMatch":true}' },
    );
    const c = await client();
    expect([
      await c.verifyBankAccount("a1", "000123456789"),
      await c.verifyBankAccount("a1", "021000021", "000123456789"),
    ]).toEqual([true, true]);
    const posts = g
      .payloads()
      .filter((p): p is { verificationPayload: string; verificationType: string } => p !== undefined);
    expect(posts.map((p) => [p.verificationPayload, p.verificationType])).toEqual([
      ["payload-1", "BANK_ACCOUNT_NUMBER"],
      ["payload-1", "BANK_IDENTIFIER::BANK_ACCOUNT_NUMBER"],
    ]);
  });

  it("without a key: gets the verification key first, then verifies (both overloads)", async () => {
    const { g, client } = gateway();
    g.on("GET", "/v1.1/applications/a1/verify", { json: await verifyKeyResponse(g) }).on(
      "POST",
      "/v1.1/applications/a1/verifyWithLockandConfirm",
      { json: '{"isMatch":true}' },
    );
    const c = await client();
    expect(await c.verifyWithLockAndConfirm("a1", "000123456789")).toBe(true);
    expect(await c.verifyWithLockAndConfirm("a1", "021000021", "000123456789")).toBe(true);
    expect(g.routes()).toEqual([
      "GET /v1.1/applications/a1/verify",
      "POST /v1.1/applications/a1/verifyWithLockandConfirm",
      "GET /v1.1/applications/a1/verify",
      "POST /v1.1/applications/a1/verifyWithLockandConfirm",
    ]);
    expect(await hmacOf(g, (g.payloads()[3] as { secureHash: string }).secureHash)).toBe(
      hmac("021000021::000123456789"),
    );
  });

  it("checks before sending: required arguments, a secret that is standard Base64 and not empty, a verification key configured", async () => {
    const { g, client } = gateway();
    const c = await client();
    await expect(c.verifyBankAccount(keyFor("c2VjcmV0"), "a1", anyArg(null))).rejects.toThrow(notNull("accountNumber"));
    await expect(c.verifyBankAccount(anyArg(null), "a1", "1", "2")).rejects.toThrow(notNull("verificationKey"));
    await expect(c.verifyBankAccount({ verificationPayload: "p" }, "a1", "1")).rejects.toThrow(
      notNull("verificationKey.secretKey"),
    );
    for (const bad of ["not base64!", "", "c2VjcmV0-_"]) {
      const e = await rejection(c.verifyBankAccount(keyFor(bad), "a1", "1"));
      expect([e.constructor, e.message]).toEqual([LPGInvalidRequestError, "Invalid verification secret key"]);
    }
    expect(await rejection(c.verifyBankAccount(keyFor(anyArg(42)), "a1", "1"))).toBeInstanceOf(LPGInvalidRequestError);
    const serialised: VerificationKey = { secretKey: "[REDACTED]", verificationPayload: "[REDACTED]" }; // what JSON.stringify gives for a fetched key
    await expect(c.verifyBankAccount(serialised, "a1", "1")).rejects.toThrow(
      /serialised with JSON\.stringify, which redacts it; pass the key object itself/,
    );
    const noKey = new FakeGateway();
    const e = await rejection((await noKey.client()).verifyBankAccount(keyFor("c2VjcmV0"), "a1", "1"));
    expect([e.constructor, e.message]).toEqual([LPGKeyError, "No verification public key provider is configured"]);
    expect([g.seen.length, noKey.seen.length]).toEqual([0, 0]);
  });
});
