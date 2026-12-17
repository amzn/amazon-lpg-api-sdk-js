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
 * Java Lombok `@NonNull` on a public method's parameter: the message of the NullPointerException Lombok throws
 * ("<name> is marked non-null but is null"), as a TypeError. `undefined` counts as null.
 * @internal
 */
export function nonNull<T>(value: T, name: string): NonNullable<T> {
  if (value === null || value === undefined) throw new TypeError(`${name} is marked non-null but is null`);
  return value as NonNullable<T>;
}

/** {@link nonNull} for a Java `String` parameter: anything else a JavaScript caller passes is a TypeError. @internal */
export function nonNullString(value: unknown, name: string): string {
  const v = nonNull(value, name);
  if (typeof v !== "string") throw new TypeError(`${name} must be a string`);
  return v;
}
