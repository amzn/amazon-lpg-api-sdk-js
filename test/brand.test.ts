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
/** The cross-copy brand helpers (src/util/brand.ts). */
import { describe, expect, it } from "vitest";
import { brand, BRAND_NAMESPACE, hasBrand, readBrand } from "../src/util/brand.js";

describe("brand", () => {
  it("is the registered symbol under the package name, the same in every copy", () => {
    expect(BRAND_NAMESPACE).toBe("@amazon/amazon-lpg-api-sdk-js");
    expect(brand("Thing")).toBe(Symbol.for("@amazon/amazon-lpg-api-sdk-js/Thing"));
    expect(brand("Thing").description).toBe("@amazon/amazon-lpg-api-sdk-js/Thing");
    expect(brand("Thing")).not.toBe(brand("Other"));
  });
});

describe("readBrand", () => {
  const key = brand("test/readBrand");
  it("reads the brand of an object, own or inherited", () => {
    expect(readBrand({ [key]: "LPGError" }, key)).toBe("LPGError");
    expect(readBrand(Object.create({ [key]: true }), key)).toBe(true);
    expect(readBrand({}, key)).toBeUndefined();
  });
  it("is undefined, without throwing, for primitives, null and undefined", () => {
    for (const v of [undefined, null, 0, "", "x", true, 1n, key]) expect(readBrand(v, key)).toBeUndefined();
  });
  it("does not treat a function as a branded value", () => {
    const f = Object.assign(() => {}, { [key]: true });
    expect(readBrand(f, key)).toBeUndefined();
  });
});

describe("hasBrand", () => {
  const key = brand("test/hasBrand");
  it("needs the brand to be exactly true", () => {
    expect(hasBrand({ [key]: true }, key)).toBe(true);
    for (const v of [1, "true", {}, false]) expect(hasBrand({ [key]: v }, key)).toBe(false);
    expect(hasBrand({ [brand("test/other")]: true }, key)).toBe(false);
    expect(hasBrand(null, key)).toBe(false);
  });
  it("needs a function under every listed member, own or inherited", () => {
    const methods = ["toJSON", "toString"];
    expect(hasBrand({ [key]: true, toJSON() {} }, key, methods)).toBe(true); // toString from Object.prototype
    expect(hasBrand(Object.assign(Object.create(null), { [key]: true, toJSON() {} }), key, methods)).toBe(false);
    expect(hasBrand({ [key]: true, toJSON: "x" }, key, methods)).toBe(false);
    expect(hasBrand({ [key]: true }, key, ["compareTo"])).toBe(false);
    expect(hasBrand({ [key]: true, [Symbol.toPrimitive]() {} }, key, [Symbol.toPrimitive])).toBe(true);
    expect(hasBrand({ [key]: true }, key, [Symbol.toPrimitive])).toBe(false);
  });
});
