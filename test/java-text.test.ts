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
/** The text Java encodes with getBytes(UTF_8) (src/util/java-text.ts). */
import { describe, expect, it } from "vitest";
import { javaUtf8Text } from "../src/util/java-text.js";

describe("javaUtf8Text: the text Java encodes with getBytes(UTF_8)", () => {
  it.each([
    ["", ""],
    ["plain é €", "plain é €"],
    ["\u{1F600}", "\u{1F600}"],
    ["\ud800", "?"],
    ["a\udc00b", "a?b"],
    ["\ude00\ud83d", "??"],
    ["\u{1F600}\ud800\u{1F600}", "\u{1F600}?\u{1F600}"],
    ["\ud83d\ud83d\ude00", "?\u{1F600}"],
  ])("%j -> %j", (input, expected) => {
    expect(javaUtf8Text(input)).toBe(expected);
  });
});
