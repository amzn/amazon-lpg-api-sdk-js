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
 * The Amazon side of an LPG exchange, for tests: test key pairs for both parties, opening a request envelope and
 * sealing a response envelope. Uses `jose` directly, never the SDK's envelope code, so a test of the SDK does not
 * check the SDK against itself. The format is the one src/jose/envelope.ts documents: a JWE (RSA-OAEP-256, A256GCM)
 * around a JWS whose claims carry the JSON text in `payload`.
 */
import { CompactEncrypt, CompactSign, compactDecrypt, compactVerify } from "jose";
import { holding, rsaPair, securityKey, type TestPair } from "./keys.js";
import type { SecurityKey, SecurityKeyProvider } from "../../src/keys/keys.js";

/** The four key pairs of an exchange, made fresh per test file. */
export interface Parties {
  /** Amazon signs responses with this pair's private key. */
  amazonSigning: TestPair;
  /** Partners encrypt requests to this pair's public key. */
  amazonEncryption: TestPair;
  /** The partner signs requests with this pair's private key. */
  partnerSigning: TestPair;
  /** Amazon encrypts responses to this pair's public key. */
  partnerEncryption: TestPair;
}

export const parties = (): Parties => ({
  amazonSigning: rsaPair(),
  amazonEncryption: rsaPair(),
  partnerSigning: rsaPair(),
  partnerEncryption: rsaPair(),
});

/** Key IDs used with {@link parties}. */
export const KID = {
  amazonSigning: "amazon-signing",
  amazonEncryption: "amazon-encryption",
  partnerSigning: "partner-signing",
  partnerEncryption: "partner-encryption",
} as const;

/** The partner's side of {@link parties}: the keys as the SDK's options take them. */
export function partnerKeys(p: Parties): {
  signingKey: SecurityKey;
  encryptionKey: SecurityKey;
  decryption: SecurityKeyProvider;
  verification: SecurityKeyProvider;
} {
  return {
    signingKey: securityKey(KID.partnerSigning, p.partnerSigning, "private"),
    encryptionKey: securityKey(KID.amazonEncryption, p.amazonEncryption, "public"),
    decryption: holding(securityKey(KID.partnerEncryption, p.partnerEncryption, "private")),
    verification: holding(securityKey(KID.amazonSigning, p.amazonSigning, "public")),
  };
}

/** What a request envelope holds once opened: both protected headers and the claims. */
export interface OpenedRequest {
  jweHeader: Record<string, unknown>;
  jwsHeader: Record<string, unknown>;
  claims: Record<string, unknown>;
  /** The `payload` claim parsed as JSON (plain JSON.parse: the tests compare small values). */
  payload: unknown;
}

/** Decrypts a request with Amazon's encryption key and verifies it with the partner's signing key. */
export async function openRequest(jwe: string, p: Parties): Promise<OpenedRequest> {
  const d = await compactDecrypt(jwe, p.amazonEncryption.privateKey, {
    keyManagementAlgorithms: ["RSA-OAEP-256"],
    contentEncryptionAlgorithms: ["A256GCM"],
  });
  const v = await compactVerify(new TextDecoder().decode(d.plaintext), p.partnerSigning.publicKey, {
    algorithms: ["PS256"],
  });
  const claims = JSON.parse(new TextDecoder().decode(v.payload)) as Record<string, unknown>;
  return {
    jweHeader: d.protectedHeader,
    jwsHeader: v.protectedHeader,
    claims,
    payload: JSON.parse(String(claims.payload)),
  };
}

/** Seals `payloadJson` as an LPG response: signed with Amazon's signing key (PS256), encrypted to the partner's key. */
export async function sealResponse(
  payloadJson: string,
  p: Parties,
  kids: { sign?: string; encrypt?: string } = {},
): Promise<string> {
  const jws = await new CompactSign(new TextEncoder().encode(JSON.stringify({ payload: payloadJson })))
    .setProtectedHeader({ alg: "PS256", kid: kids.sign ?? KID.amazonSigning })
    .sign(p.amazonSigning.privateKey);
  return new CompactEncrypt(new TextEncoder().encode(jws))
    .setProtectedHeader({ alg: "RSA-OAEP-256", enc: "A256GCM", cty: "JWT", kid: kids.encrypt ?? KID.partnerEncryption })
    .encrypt(p.partnerEncryption.publicKey);
}
