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
 * The Java SDK's message classes for Lending Partner Gateway (LPG) messages, which partners can call directly
 * outside the client (Java `com.amazon.lending.security` and `security.impl`): {@link LPGMessageEncrypter} (incl.
 * `encryptBankAccountNumber`, the lender bank-account onboarding helper), {@link LPGMessageDecrypter},
 * {@link LPGMessageSignerAndVerifier}, {@link LPGMessageHandler} and {@link TkzMessageHandler}. They run the same
 * code as the client's own envelope. Java's `SignedJWT` arguments and results are JWS compact strings here. TKZ is
 * the Java SDK's name for the bank account verification flow, whose service accepts only RS256 (Java: "TKZ only
 * supports RS256"); responses are verified as RS256 or PS256, as in Java.
 */
import { KeyObject } from "node:crypto";
import { LPGEncryptionError, Messages } from "../errors/errors.js";
import {
  JWE_ALG,
  JWE_ENC,
  claimsPayload,
  decryptJwe,
  encryptJws,
  loadJose,
  signPs256,
  tkzSign,
  verifyJws,
} from "../jose/envelope.js";
import { parseKeyText, rsaKey, type SecurityKey, type SecurityKeyProvider } from "../keys/keys.js";
import { sha256Hex } from "./hash.js";
import { javaUtf8Bytes } from "../util/java-text.js";
import { nonNull, nonNullString } from "../util/non-null.js";

/**
 * Stands in for a null Java `keyProvider` field: Java calls it inside the envelope's try, so its NullPointerException
 * becomes the envelope's "Failed to get … key" error, after the header checks.
 */
const missingProvider = (name: string): SecurityKeyProvider => ({
  getKeyById: () => Promise.reject(new TypeError(`${name} is null`)),
});

/** Java `MessageEncrypter`. */
export interface MessageEncrypter {
  /** A JWE (RSA-OAEP-256/A256GCM, `cty: "JWT"`, the key's `kid`) around a JWS compact string. */
  encrypt(signedJwt: string): Promise<string>;
  /** See {@link encryptBankAccountNumber}. */
  encryptBankAccountNumber(bankAccountNumber: string): Promise<string>;
}

/** Java `MessageDecrypter`. */
export interface MessageDecrypter {
  /** Decrypts a JWE and returns its content (the inner JWS compact string). */
  decrypt(payload: string): Promise<string>;
}

/** Java `MessageSignerAndVerifier`. */
export interface MessageSignerAndVerifier {
  /**
   * The request JWS: PS256, `typ: "lpg-req+jwt"`, claims `payload`, `iat`, `nbf`, `exp` = `iat` + 300, `jti`
   * ("Psa": RSASSA-PSS, Java's method name).
   */
  signWithPsa(payload: string): Promise<string>;
  /**
   * The JWS for the TKZ bank account verification flow: RS256 (the only algorithm TKZ accepts), header `{kid, alg}`,
   * claims `{payload}`.
   */
  sign(payload: string): Promise<string>;
  /**
   * Verifies a JWS (RS256 or PS256, key by `kid`). Throws LPGSignatureError when it does not verify, and
   * LPGEncryptionError("Failed to parse payload") when it is not a JWS.
   */
  verify(signedJwt: string): Promise<void>;
}

/** Java `MessageHandler`. */
export interface MessageHandler {
  /** Signs `payload` and encrypts the JWS; returns the compact JWE. */
  signAndEncrypt(payload: string): Promise<string>;
  /**
   * Encrypts a bank account number for lender bank-account onboarding (the module function
   * `encryptBankAccountNumber`); TkzMessageHandler rejects it with LPGEncryptionError.
   */
  encryptBankAccountNumber(bankAccountNumber: string): Promise<string>;
  /** Decrypts, verifies and returns the `payload` claim. */
  decryptAndVerify(payload: string): Promise<string>;
}

/** An RSA public KeyObject, from PEM (SPKI) text or a KeyObject. */
function publicKeyOf(amazonPublicKey: string | KeyObject): KeyObject {
  nonNull(amazonPublicKey, "amazonPublicKey");
  if (typeof amazonPublicKey === "string") return parseKeyText(amazonPublicKey, "public");
  if (amazonPublicKey instanceof KeyObject) return rsaKey(amazonPublicKey, "public");
  throw new TypeError("amazonPublicKey must be PEM text (BEGIN PUBLIC KEY) or a KeyObject");
}

/**
 * Encrypts a bank account number for lender bank-account onboarding, as Java
 * `LPGMessageEncrypter.encryptBankAccountNumber` does: a compact JWE, `alg` RSA-OAEP-256 (SHA-256, MGF1-SHA-256),
 * `enc` A256GCM, header members in Java's order `x5t#S256`, `kid`, `enc`, `alg` (no `cty`, no `typ`), where
 * `kid` = lowercase hex SHA-256 of the key's SPKI DER and `x5t#S256` = base64url SHA-256 of it (as Java writes it:
 * a thumbprint of the public key, not of a certificate). The plaintext is the UTF-8 of `bankAccountNumber` exactly
 * as given (not trimmed; an unpaired surrogate is `?`, as Java's `getBytes(UTF_8)`). Any key ID Amazon Lending
 * gives you is not used (Java ignores it too).
 * @param amazonPublicKey - the RSA public key Amazon Lending gives you for bank-account onboarding (the Java README's
 *   `amazonPublicKey`): PEM (`BEGIN PUBLIC KEY`) or a KeyObject.
 * @param bankAccountNumber - the account number, as text.
 * @throws TypeError for a missing or non-string account number or key argument; LPGKeyError for PEM over 8192
 *   bytes or a key that is not an RSA public key; LPGEncryptionError("Unable to perform encryption") for a key
 *   under 2048 bits or any other failed encryption, with the cause.
 */
export async function encryptBankAccountNumber(
  amazonPublicKey: string | KeyObject,
  bankAccountNumber: string,
): Promise<string> {
  const plaintext = nonNullString(bankAccountNumber, "bankAccountNumber");
  const key = publicKeyOf(amazonPublicKey);
  const kid = sha256Hex(key.export({ type: "spki", format: "der" }));
  const { CompactEncrypt } = await loadJose();
  try {
    return await new CompactEncrypt(javaUtf8Bytes(plaintext))
      .setProtectedHeader({
        "x5t#S256": Buffer.from(kid, "hex").toString("base64url"),
        kid,
        enc: JWE_ENC,
        alg: JWE_ALG,
      })
      .encrypt(key);
  } catch (e) {
    throw new LPGEncryptionError(Messages.UNABLE_TO_PERFORM_ENCRYPTION, { cause: e });
  }
}

/** Java `LPGMessageEncrypter`: encrypts to one public key (`type: "public"`). */
export class LPGMessageEncrypter implements MessageEncrypter {
  readonly #key: SecurityKey | null | undefined;

  constructor(encryptionKey: SecurityKey | null | undefined) {
    this.#key = encryptionKey;
  }

  async encrypt(signedJwt: string): Promise<string> {
    const jws = nonNullString(signedJwt, "signedJWT");
    if (jws.split(".").length !== 3) throw new TypeError("signedJWT must be a JWS compact serialisation");
    return encryptJws(jws, nonNull(this.#key, "encryptionKey"));
  }

  /** {@link encryptBankAccountNumber} with this key (its key ID is not used, as in Java). */
  async encryptBankAccountNumber(bankAccountNumber: string): Promise<string> {
    nonNullString(bankAccountNumber, "bankAccountNumber"); // Java's Lombok @NonNull check runs before the key is read

    return encryptBankAccountNumber(nonNull(this.#key, "encryptionKey").key, bankAccountNumber);
  }
}

/** Java `LPGMessageDecrypter`: decrypts with the private key the JWE `kid` names (`keyProvider`, type `private`). */
export class LPGMessageDecrypter implements MessageDecrypter {
  readonly #provider: SecurityKeyProvider | null | undefined;

  constructor(keyProvider: SecurityKeyProvider | null | undefined) {
    this.#provider = keyProvider;
  }

  async decrypt(payload: string): Promise<string> {
    return decryptJwe(nonNullString(payload, "payload"), this.#provider ?? missingProvider("keyProvider"));
  }
}

/**
 * Verifies `jws` and returns its claims bytes when `verifier` is an LPGMessageSignerAndVerifier whose `verify` is not
 * overridden; returns undefined for any other verifier, so the handler calls its public `verify` (which returns
 * nothing, as in Java). Assigned in LPGMessageSignerAndVerifier's static block, the only code that can read its
 * private members.
 */
let sdkVerifiedClaims!: (verifier: MessageSignerAndVerifier, jws: string) => Promise<Uint8Array> | undefined;

/**
 * Java `LPGMessageSignerAndVerifier`: signs with `signingKey` (a private key) and verifies with the public key the
 * JWS `kid` names in `keyProvider`. Either may be null when that side is not used.
 */
export class LPGMessageSignerAndVerifier implements MessageSignerAndVerifier {
  readonly #provider: SecurityKeyProvider | null | undefined;
  readonly #signingKey: SecurityKey | null | undefined;

  constructor(keyProvider: SecurityKeyProvider | null | undefined, signingKey: SecurityKey | null | undefined) {
    this.#provider = keyProvider;
    this.#signingKey = signingKey;
  }

  async signWithPsa(payload: string): Promise<string> {
    return signPs256(nonNullString(payload, "payload"), nonNull(this.#signingKey, "signingKey"));
  }

  async sign(payload: string): Promise<string> {
    return tkzSign(nonNullString(payload, "payload"), nonNull(this.#signingKey, "signingKey"));
  }

  async verify(signedJwt: string): Promise<void> {
    await this.#verifiedClaims(signedJwt);
  }

  async #verifiedClaims(signedJwt: string): Promise<Uint8Array> {
    return verifyJws(nonNullString(signedJwt, "signedJWT"), this.#provider ?? missingProvider("keyProvider"));
  }

  static {
    const ownVerify = LPGMessageSignerAndVerifier.prototype.verify;
    sdkVerifiedClaims = (verifier, jws) =>
      typeof verifier === "object" && #provider in verifier && verifier.verify === ownVerify
        ? verifier.#verifiedClaims(jws)
        : undefined;
  }
}

/**
 * What both Java handlers share (held, not inherited: Java's two classes are independent): the three parts, the
 * request with the given signing step, and the response (decrypt, verify, then the `payload` claim of the verified
 * JWS). With the SDK's own verifier the claims are the bytes it verified; with another verifier, whose `verify`
 * returns nothing (as in Java), they are read from the JWS it accepted.
 */
class HandlerParts {
  constructor(
    readonly enc: MessageEncrypter | null | undefined,
    readonly dec: MessageDecrypter | null | undefined,
    readonly sv: MessageSignerAndVerifier | null | undefined,
  ) {}

  async signAndEncrypt(sign: (sv: MessageSignerAndVerifier) => Promise<string>): Promise<string> {
    const jws = await sign(nonNull(this.sv, "messageSignerAndVerifier"));
    return nonNull(this.enc, "messageEncrypter").encrypt(jws);
  }

  async decryptAndVerify(payload: string): Promise<string> {
    const jws: unknown = await nonNull(this.dec, "messageDecrypter").decrypt(payload);
    // A partner's own decrypter must keep the interface: a string, the JWS the verifier then checks.
    if (typeof jws !== "string") throw new TypeError("messageDecrypter.decrypt must return a string");
    const verifier = nonNull(this.sv, "messageSignerAndVerifier");
    const verified = sdkVerifiedClaims(verifier, jws);
    if (verified !== undefined) return claimsPayload(await verified);
    await verifier.verify(jws);
    const parts = jws.split(".");
    if (parts.length !== 3) throw new LPGEncryptionError(Messages.FAILED_TO_PARSE_PAYLOAD);
    return claimsPayload(Buffer.from(parts[1], "base64url"));
  }
}

/**
 * Java `LPGMessageHandler`: PS256 request JWS inside a JWE; responses decrypted, verified and unwrapped. Parts a
 * flow does not use may be null.
 */
export class LPGMessageHandler implements MessageHandler {
  readonly #parts: HandlerParts;

  constructor(
    messageEncrypter: MessageEncrypter | null | undefined,
    messageDecrypter: MessageDecrypter | null | undefined,
    messageSignerAndVerifier: MessageSignerAndVerifier | null | undefined,
  ) {
    this.#parts = new HandlerParts(messageEncrypter, messageDecrypter, messageSignerAndVerifier);
  }

  async signAndEncrypt(payload: string): Promise<string> {
    return this.#parts.signAndEncrypt((sv) => sv.signWithPsa(payload));
  }

  async encryptBankAccountNumber(bankAccountNumber: string): Promise<string> {
    return nonNull(this.#parts.enc, "messageEncrypter").encryptBankAccountNumber(bankAccountNumber);
  }

  async decryptAndVerify(payload: string): Promise<string> {
    return this.#parts.decryptAndVerify(payload);
  }
}

/**
 * Java `TkzMessageHandler`, for the TKZ bank account verification flow: the RS256 JWS (the only algorithm TKZ
 * accepts) inside a JWE; `encryptBankAccountNumber` is not supported.
 */
export class TkzMessageHandler implements MessageHandler {
  readonly #parts: HandlerParts;

  constructor(
    messageEncrypter: MessageEncrypter | null | undefined,
    messageDecrypter: MessageDecrypter | null | undefined,
    messageSignerAndVerifier: MessageSignerAndVerifier | null | undefined,
  ) {
    this.#parts = new HandlerParts(messageEncrypter, messageDecrypter, messageSignerAndVerifier);
  }

  async signAndEncrypt(payload: string): Promise<string> {
    return this.#parts.signAndEncrypt((sv) => sv.sign(payload));
  }

  async encryptBankAccountNumber(_bankAccountNumber: string): Promise<string> {
    throw new LPGEncryptionError("encryptBankAccountNumber is not supported in TKZ flow");
  }

  async decryptAndVerify(payload: string): Promise<string> {
    return this.#parts.decryptAndVerify(payload);
  }
}
