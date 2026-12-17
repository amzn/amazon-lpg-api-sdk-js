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
 * Cross-copy brands for the SDK's value and error classes. A process can load two copies of this package (the ESM and
 * the CommonJS build side by side, or two installed versions); each copy has its own classes, so a plain `instanceof`
 * fails for a value made by the other copy. Instances therefore carry a registered symbol (`Symbol.for`, the same in
 * every copy), and `instanceof` accepts a branded value from another copy when it also has the members its type
 * promises. The key carries no version, so it is a compatibility contract: a release that changes what a branded type
 * holds must also change its brand name.
 */

/** The prefix of every brand key: the package name. */
export const BRAND_NAMESPACE = "@amazon/amazon-lpg-api-sdk-js";

/**
 * The registered symbol `Symbol.for("@amazon/amazon-lpg-api-sdk-js/<name>")`: the same symbol in every copy. It keys
 * a brand, or any other slot copies must share (such as Decimal's Java text), which {@link readBrand} reads.
 */
export function brand(name: string): symbol {
  return Symbol.for(`${BRAND_NAMESPACE}/${name}`);
}

/** `value[key]` for an object, else undefined (never throws for a primitive, null or undefined). */
export function readBrand(value: unknown, key: symbol): unknown {
  return typeof value === "object" && value !== null ? (value as Record<symbol, unknown>)[key] : undefined;
}

/**
 * True when `value` is an object whose `key` brand is `true` and that has a function under each of `methods`: what
 * an instance from another copy of the package has, so code that narrows on `instanceof` can call those methods. A
 * class's check lists every method its type promises; only a plain mark with no members lists none. Reading the
 * members can throw (a throwing getter, a revoked Proxy): that error propagates.
 */
export function hasBrand(value: unknown, key: symbol, methods: readonly PropertyKey[] = []): value is object {
  return (
    readBrand(value, key) === true &&
    methods.every((m) => typeof (value as Record<PropertyKey, unknown>)[m] === "function")
  );
}
