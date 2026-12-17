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
/** The node:crypto hash given to SignatureV4 (src/aws/sha256.ts). */
import { describe, expect, it } from "vitest";
import { NodeSha256 } from "../src/aws/sha256.js";

const hex = async (h: NodeSha256) => Buffer.from(await h.digest()).toString("hex");

describe("NodeSha256", () => {
  it("SHA-256 without a secret, over strings, ArrayBuffers and views (at their offset); reset starts over", async () => {
    const plain = new NodeSha256();
    plain.update("ab");
    plain.update(new TextEncoder().encode("xcx").subarray(1, 2));
    plain.update(new TextEncoder().encode("d").buffer);
    expect(await hex(plain)).toBe("88d4266fd4e6338d13b845fcf289579d209c897823b9217da3e161936f031589"); // SHA-256("abcd")
    plain.reset();
    plain.update("abc");
    expect(await hex(plain)).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"); // FIPS 180-2 "abc"
  });

  it("HMAC-SHA256 with a secret given as a string, a view at an offset or an ArrayBuffer; reset keeps the secret", async () => {
    // RFC 4231 test case 2: key "Jefe", data "what do ya want for nothing?".
    for (const key of [
      "Jefe",
      new TextEncoder().encode("xJefex").subarray(1, 5),
      new TextEncoder().encode("Jefe").buffer,
    ]) {
      const mac = new NodeSha256(key);
      mac.update("data");
      mac.reset();
      mac.update("what do ya want for nothing?");
      expect(await hex(mac)).toBe("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
    }
  });
});
