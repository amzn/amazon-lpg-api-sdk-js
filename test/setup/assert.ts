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
/** Assertion helpers shared by the test files. */
import { expect } from "vitest";

/** The value a promise rejects with; fails the test when it resolves. */
export async function rejection(p: Promise<unknown>): Promise<Error> {
  return p.then(
    () => expect.unreachable("expected a rejection"),
    (e: unknown) => e as Error,
  );
}

/** The TypeError Lombok's `@NonNull` message gives (src/util/non-null.ts). */
export function notNull(name: string): TypeError {
  return new TypeError(`${name} is marked non-null but is null`);
}

/** A JavaScript caller's argument outside the declared type (null, a number, ...), to test the runtime checks. */
export function anyArg(value: unknown): never {
  return value as never;
}
