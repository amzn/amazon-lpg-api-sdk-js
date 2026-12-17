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
 * The Java SDK's public helper classes `com.amazon.lending.security.util.KeyUtil` and `HashUtils`, and
 * `VerificationKey.getSecretKeyBytes` ({@link secretKeyBytes}), so Java code that calls them ports one to one. Static
 * methods on classes of the same names. Byte arrays are Uint8Arrays; Java's checked exceptions are SDK errors.
 */
import type { KeyObject } from "node:crypto";
import { types } from "node:util";
import { defaultKeyId, derKey, keyType, parseKey, type KeyType, type SecurityKey } from "../keys/keys.js";
import { decodeBase64Java } from "./base64.js";
import { hexEncode, hmacSha256, hmacSha256Base64, sha256Hex } from "./hash.js";
import { nonNull, nonNullString } from "../util/non-null.js";

/**
 * A Java `byte[]` parameter: any Uint8Array, including one from another JavaScript realm (a vm context, an iframe or a
 * worker), as a Buffer over the same bytes.
 */
function bytes(value: unknown, name: string): Buffer {
  const v = nonNull(value, name);
  if (!types.isUint8Array(v)) throw new TypeError(`${name} must be a Uint8Array`);
  return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
}

/** A Java `String` (hash.ts hashes its Java UTF-8 bytes) or `byte[]` parameter of the overloaded HashUtils methods. */
function textOrBytes(value: unknown, name: string): string | Buffer {
  const v = nonNull(value, name);
  if (typeof v !== "string" && !types.isUint8Array(v)) throw new TypeError(`${name} must be a string or a Uint8Array`);
  return typeof v === "string" ? v : bytes(v, name);
}

/** Java `KeyUtil`. */
export class KeyUtil {
  private constructor() {}

  /**
   * A key from PEM text (Java `KeyUtil.getKeyById(keyId, keyContent, EncryptionKey.class | DecryptionKey.class)`):
   * `type` `"public"` reads an SPKI `BEGIN PUBLIC KEY`, `"private"` a PKCS#8 `BEGIN PRIVATE KEY`. The key ID is
   * `keyId`, or when it is null/undefined the uppercase hex MD5 of the PEM text (Java's default).
   */
  static getKeyById(keyId: string | null | undefined, keyContent: string, type: KeyType): SecurityKey {
    keyType(nonNull(type, "type"));
    if (typeof keyContent !== "string") throw new TypeError("keyContent must be a string");
    return { keyId: keyId ?? defaultKeyId(keyContent), type, key: parseKey(keyContent, type) };
  }

  /** An RSA public key from SPKI (X.509) DER bytes (Java `generatePublicKey`). */
  static generatePublicKey(keyData: Uint8Array): KeyObject {
    return derKey(bytes(keyData, "keyData"), "public");
  }

  /** An RSA private key from PKCS#8 DER bytes (Java `generatePrivateKey`). */
  static generatePrivateKey(keyData: Uint8Array): KeyObject {
    return derKey(bytes(keyData, "keyData"), "private");
  }

  /** Uppercase hex MD5 (Java `getMd5Checksum`; the default key ID is this over the PEM text's UTF-8 bytes). */
  static getMd5Checksum(keyData: Uint8Array): string {
    return defaultKeyId(bytes(keyData, "keyData"));
  }
}

/** Java `HashUtils`. Strings are hashed as Java's UTF-8 bytes (an unpaired surrogate is `?`). */
export class HashUtils {
  private constructor() {}

  /** HMAC-SHA256 (Java `hmacSha256`). An empty key is refused, as Java's `SecretKeySpec` ("Empty key"). */
  static hmacSha256(key: Uint8Array, data: string): Uint8Array {
    const k = bytes(key, "key");
    return new Uint8Array(hmacSha256(k, nonNullString(data, "data")));
  }

  /** Standard Base64 (with padding) of {@link HashUtils.hmacSha256} (Java `hmacSha256Base64`). */
  static hmacSha256Base64(key: Uint8Array, data: string): string {
    const k = bytes(key, "key");
    return hmacSha256Base64(k, nonNullString(data, "data"));
  }

  /** Lowercase hex SHA-256 of a string's UTF-8 bytes or of bytes (Java `sha256Hex`). */
  static sha256Hex(data: string | Uint8Array): string {
    return sha256Hex(textOrBytes(data, "data"));
  }

  /** Lowercase hex of a string's UTF-8 bytes or of bytes (Java `hexEncode`). */
  static hexEncode(data: string | Uint8Array): string {
    return hexEncode(textOrBytes(data, "data"));
  }
}

/**
 * Java `VerificationKey.getSecretKeyBytes()`: the secret key decoded as Java's `Base64.getDecoder()` does (the strict
 * alphabet, padding optional but correct when present). A TypeError where Java throws IllegalArgumentException.
 * Accepts any object with a `secretKey` string, the shape of Java's `com.amazon.lending.model.VerificationKey`.
 */
export function secretKeyBytes(verificationKey: { secretKey?: string | undefined }): Uint8Array {
  const b = decodeBase64Java(nonNullString(nonNull(verificationKey, "verificationKey").secretKey, "secretKey"));
  if (b === undefined) throw new TypeError("Illegal base64 secret key");
  return new Uint8Array(b);
}
