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
/** The JSON number grammar (src/util/json-number.ts). */
import { describe, expect, it } from "vitest";
import { JSON_NUMBER } from "../src/util/json-number.js";

describe("JSON_NUMBER", () => {
  it("accepts exactly RFC 8259 numbers", () => {
    for (const t of ["0", "-0", "12", "-12.50", "1e5", "1E+5", "1.5e-07", "0.0", "-0.0E-0"])
      expect(JSON_NUMBER.test(t), t).toBe(true);
    for (const t of ["", "-", "+1", "01", "1.", ".5", "1e", "1e+", "0x1", " 1", "1 ", "1_000", "Infinity", "NaN", "١"])
      expect(JSON_NUMBER.test(t), t).toBe(false);
  });
  it("captures sign, integer, fraction and exponent", () => {
    expect([...JSON_NUMBER.exec("-12.50E+3")!].slice(1)).toEqual(["-", "12", "50", "+3"]);
    expect([...JSON_NUMBER.exec("7")!].slice(1)).toEqual([undefined, "7", undefined, undefined]);
  });
});
