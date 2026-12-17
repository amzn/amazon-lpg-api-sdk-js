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
 * Base64 as Java's basic decoder reads it (src/security/base64.ts), checked against Java-made expectations
 * (test/vectors/base64.json, written by the JDK on the Java SDK classpath).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { decodeBase64Java } from "../src/security/base64.js";

const V = JSON.parse(readFileSync(join(import.meta.dirname, "vectors/base64.json"), "utf8")) as {
  base64: { in: string; hex: string | null }[];
};
const show = (s: string) => JSON.stringify(s);

describe("decodeBase64Java = Java Base64.getDecoder().decode (undefined where Java throws)", () => {
  it.each(V.base64.map((v) => [show(v.in), v] as const))("%s", (_, v) => {
    expect(decodeBase64Java(v.in)?.toString("hex") ?? null).toBe(v.hex);
  });

  it("refuses inputs that a lenient decoder (such as Node's Buffer) accepts and Java refuses", () => {
    for (const s of ["Q@Q=", "QQ=", "Q"]) {
      expect(decodeBase64Java(s), s).toBeUndefined();
    }
  });

  it("decodes into its own buffer, never Node's shared pool, for key and secret bytes", () => {
    const from = vi.spyOn(Buffer, "from");
    try {
      const b = decodeBase64Java("c2VjcmV0LWtleS1mb3ItdGhlLWtpdC0zMi1ieXRlcyE=")!;
      expect([b.byteOffset, b.buffer.byteLength]).toEqual([0, 32]);
      expect(from).not.toHaveBeenCalled(); // Buffer.from(base64) would decode into the pool first
    } finally {
      from.mockRestore();
    }
  });

  it("the vectors cover accepted and refused input, including 32-byte key shapes", () => {
    expect(V.base64.filter((v) => v.hex === null).length).toBeGreaterThan(10);
    expect(V.base64.filter((v) => v.hex !== null).length).toBeGreaterThan(10);
    expect(V.base64.filter((v) => v.in.length === 44 && v.hex?.length === 64).length).toBe(1);
  });
});
