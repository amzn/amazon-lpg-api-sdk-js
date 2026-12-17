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
/** Global setup for the net guard: resets the counter file, then reports (and fails on) blocked attempts. */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export function setup(): () => void {
  const file = process.env.NET_GUARD_LOG;
  if (!file) throw new Error("NET_GUARD_LOG is not set (vitest config)");
  writeFileSync(file, "");
  return () => {
    if (!existsSync(file)) {
      console.error(`NET-GUARD counter file ${file} is missing: the guard verdict is unknown`);
      process.exitCode = 1;
      return;
    }
    const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
    console.log(`NET-GUARD blocked=${lines.length}${lines.length ? ` (${[...new Set(lines)].join("; ")})` : ""}`);
    // The directory this run's vitest config made (NET_GUARD_DIR, holding this counter file) goes; an inherited
    // counter file is only emptied.
    const own = process.env.NET_GUARD_DIR;
    if (own && dirname(file) === own) rmSync(own, { recursive: true, force: true });
    else writeFileSync(file, "");
    if (lines.length) process.exitCode = 1;
  };
}
