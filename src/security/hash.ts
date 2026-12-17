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
 * Hash helpers (Java HashUtils), on node:crypto. A string argument is hashed as its Java UTF-8 bytes
 * (`getBytes(UTF_8)`: a lone surrogate is `?`). Hex is lowercase; Base64 is standard with padding.
 */
import { createHash, createHmac } from "node:crypto";
import { javaUtf8Bytes } from "../util/java-text.js";

/** HMAC-SHA256 of `data`'s Java UTF-8 bytes. @throws TypeError for an empty key, as Java's `SecretKeySpec` ("Empty key"). */
export function hmacSha256(key: Uint8Array, data: string): Buffer {
  if (key.length === 0) throw new TypeError("Empty key");
  return createHmac("sha256", key).update(javaBytes(data)).digest();
}

/** Standard Base64 (with padding) of {@link hmacSha256}. */
export function hmacSha256Base64(key: Uint8Array, data: string): string {
  return hmacSha256(key, data).toString("base64");
}

/** SHA-256 of bytes, or of a string's Java UTF-8 bytes, as lowercase hex (Java `sha256Hex`). */
export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(javaBytes(data)).digest("hex");
}

/** Bytes, or a string's Java UTF-8 bytes, as lowercase hex (Java `hexEncode`). */
export function hexEncode(data: string | Uint8Array): string {
  const bytes = javaBytes(data);
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("hex"); // a view: no copy into the pool
}

/** A string's Java UTF-8 bytes ({@link javaUtf8Bytes}: unpooled), or the bytes as given. */
function javaBytes(data: string | Uint8Array): Uint8Array {
  return typeof data === "string" ? javaUtf8Bytes(data) : data;
}
