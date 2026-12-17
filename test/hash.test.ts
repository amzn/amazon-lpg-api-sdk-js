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
 * HMAC-SHA256, SHA-256 and hex as Java HashUtils computes them (src/security/hash.ts), checked against RFC 4231 and
 * Java-made expectations (test/vectors/hash.json, written by the JDK on the Java SDK classpath).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hexEncode, hmacSha256, hmacSha256Base64, sha256Hex } from "../src/security/hash.js";

interface Vectors {
  hmac: { keyHex: string; data: string; hex: string; base64: string }[];
  sha256: { data: string; sha256Hex: string; hexEncode: string }[];
}
const V = JSON.parse(readFileSync(join(import.meta.dirname, "vectors/hash.json"), "utf8")) as Vectors;
const show = (s: string) => JSON.stringify(s);

describe("Java HashUtils known answers (RFC 4231 and Java-made)", () => {
  it.each(V.hmac.map((v) => [`key ${v.keyHex.slice(0, 16) || "''"} data ${show(v.data.slice(0, 24))}`, v] as const))(
    "HMAC-SHA256 %s",
    (_, v) => {
      const key = Buffer.from(v.keyHex, "hex");
      expect(hmacSha256(key, v.data).toString("hex")).toBe(v.hex);
      expect(hmacSha256Base64(key, v.data)).toBe(v.base64);
    },
  );

  it("an empty HMAC key is refused, as Java's SecretKeySpec refuses it", () => {
    expect(() => hmacSha256(new Uint8Array(0), "x")).toThrow(new TypeError("Empty key"));
    expect(() => hmacSha256Base64(Buffer.alloc(0), "x")).toThrow(new TypeError("Empty key"));
  });

  it("RFC 4231 test case 2 is among them", () => {
    expect(V.hmac[0]).toMatchObject({
      data: "what do ya want for nothing?",
      hex: "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
    });
  });

  it.each(V.sha256.map((v) => [show(v.data), v] as const))(
    "sha256Hex / hexEncode of %s (string and Java UTF-8 bytes)",
    (_, v) => {
      expect(sha256Hex(v.data)).toBe(v.sha256Hex);
      expect(sha256Hex(Buffer.from(v.hexEncode, "hex"))).toBe(v.sha256Hex); // the Java bytes, from the vector
      expect(hexEncode(v.data)).toBe(v.hexEncode);
    },
  );

  it("hexEncode of bytes is lowercase hex", () => {
    expect(hexEncode(new Uint8Array([0x00, 0xff, 0x10, 0xab]))).toBe("00ff10ab");
  });

  it("a string is hashed as Java's bytes (lone surrogate = '?'), bytes as given", () => {
    expect(hexEncode("\ud800")).toBe("3f");
    expect(hexEncode(new Uint8Array([0xef, 0xbf, 0xbd]))).toBe("efbfbd");
    expect(sha256Hex("\ud800")).toBe(sha256Hex("?"));
  });
});
