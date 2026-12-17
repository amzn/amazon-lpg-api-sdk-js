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
/** Java Lombok @NonNull as a TypeError (src/util/non-null.ts). */
import { describe, expect, it } from "vitest";
import { nonNull, nonNullString } from "../src/util/non-null.js";
import { anyArg, notNull } from "./setup/assert.js";

describe("nonNull and nonNullString", () => {
  it("throw Lombok's NullPointerException message for null and undefined, and return any other value", () => {
    for (const v of [null, undefined]) {
      expect(() => nonNull(v, "payload")).toThrow(notNull("payload"));
      expect(() => nonNullString(v, "payload")).toThrow(notNull("payload"));
    }
    for (const v of [0, "", false, Number.NaN]) expect(nonNull(v, "x")).toBe(v);
    expect(nonNullString("", "x")).toBe("");
    expect(() => nonNullString(anyArg(new String("x")), "x")).toThrow(new TypeError("x must be a string"));
  });
});
