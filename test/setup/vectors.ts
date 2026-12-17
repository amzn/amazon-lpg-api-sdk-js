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
/** Reads a JSON vector file from test/vectors/ (values recorded from Java; each file's `source` says how). */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function readVectors<T>(name: string): T {
  return JSON.parse(readFileSync(join(import.meta.dirname, "../vectors", name), "utf8")) as T;
}
