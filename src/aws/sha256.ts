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
 * The node:crypto SHA-256 / HMAC-SHA256 hash in the shape @smithy/signature-v4 takes (its `sha256` option).
 * @internal
 */
import { createHash, createHmac, type Hash, type Hmac } from "node:crypto";

/**
 * What SignatureV4 hashes: smithy's `SourceData`, declared here because `@smithy/types` is not a direct dependency.
 * @internal
 */
export type SourceData = string | ArrayBuffer | ArrayBufferView;

function bytes(d: SourceData): Buffer {
  if (typeof d === "string") return Buffer.from(d, "utf8");
  return ArrayBuffer.isView(d) ? Buffer.from(d.buffer, d.byteOffset, d.byteLength) : Buffer.from(d);
}

/**
 * SHA-256 (HMAC-SHA256 with a secret) in the shape SignatureV4 takes. Not @aws-crypto/sha256-js: its CommonJS-only
 * dependencies crash an esbuild ESM bundle at startup (`Dynamic require of "buffer"`). Strings are hashed as UTF-8
 * the way Node and fetch encode them (a lone surrogate becomes U+FFFD), not as Java's `String.getBytes(UTF_8)`
 * (which writes `?` for it); the signer is only given text without lone surrogates (rawPath refuses them; bodies
 * come from the JSON writer).
 * @internal
 */
export class NodeSha256 {
  readonly #secret: Buffer | undefined;
  #h: Hash | Hmac;
  constructor(secret?: SourceData) {
    this.#secret = secret === undefined ? undefined : bytes(secret);
    this.#h = this.#make();
  }
  #make(): Hash | Hmac {
    return this.#secret === undefined ? createHash("sha256") : createHmac("sha256", this.#secret);
  }
  update(data: SourceData): void {
    this.#h.update(bytes(data));
  }
  async digest(): Promise<Uint8Array> {
    return new Uint8Array(this.#h.digest());
  }
  reset(): void {
    this.#h = this.#make();
  }
}
