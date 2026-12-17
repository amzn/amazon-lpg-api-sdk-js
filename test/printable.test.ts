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
/** Log-safe text (src/util/printable.ts). */
import { describe, expect, it } from "vitest";
import { printable } from "../src/util/printable.js";

describe("printable", () => {
  it("escapes C0, DEL, C1 and the JS line separators, nothing else", () => {
    expect(printable("a\u0000\u001f\u007f\u0080\u009f\u2028\u2029b")).toBe(
      "a\\u0000\\u001f\\u007f\\u0080\\u009f\\u2028\\u2029b",
    );
    expect(printable("kid-1 \u00e9 \u20ac \u{1F600} \u00a0\u0085x")).toBe(
      "kid-1 \u00e9 \u20ac \u{1F600} \u00a0\\u0085x",
    );
  });

  it("keeps backslashes, so the result is for reading, not for parsing", () => {
    expect(printable("a\\u000ab")).toBe("a\\u000ab");
  });
});
