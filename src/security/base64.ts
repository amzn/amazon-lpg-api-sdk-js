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
const ALPHABET = /^[A-Za-z0-9+/]*$/;

/**
 * Decodes standard Base64 as Java's `Base64.getDecoder()` (RFC 4648 basic) reads it: the strict alphabet, padding
 * optional but correct when present, a final unit of one character refused. Returns undefined where Java throws.
 */
export function decodeBase64Java(s: string): Buffer | undefined {
  const pad = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
  const body = s.slice(0, s.length - pad);
  if (!ALPHABET.test(body)) return undefined;
  if (pad > 0 && s.length % 4 !== 0) return undefined;
  if (body.length % 4 === 1) return undefined;
  // Keys and secrets: decode straight into an unpooled buffer of the exact size, so no copy lands in Node's shared pool.
  const out = Buffer.alloc(Math.floor((body.length * 3) / 4));
  out.write(body, "base64");
  return out;
}
