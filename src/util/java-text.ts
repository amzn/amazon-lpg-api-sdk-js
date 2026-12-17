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
 * The text Java encodes with `getBytes(UTF_8)`: a lone surrogate becomes `?`. With the `u` flag, `\p{Surrogate}`
 * matches only an unpaired surrogate; a valid pair is one code point and is kept.
 */
export function javaUtf8Text(s: string): string {
  return s.replace(/\p{Surrogate}/gu, "?");
}

/**
 * The bytes Java's `getBytes(UTF_8)` gives for a string: {@link javaUtf8Text}, UTF-8 encoded into an unpooled buffer.
 * `Buffer.from(string)` and `Buffer.allocUnsafe` place small buffers in a shared 8 KiB slab (Node's Buffer pool), so
 * secret bytes would sit next to unrelated buffers; `Buffer.alloc` gives an unshared buffer.
 */
export function javaUtf8Bytes(s: string): Buffer {
  const text = javaUtf8Text(s);
  const out = Buffer.alloc(Buffer.byteLength(text, "utf8"));
  out.write(text, "utf8");
  return out;
}
