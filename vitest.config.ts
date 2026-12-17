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
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";
import { scrubbedEnv } from "./test/setup/env-scrub.js";

// Counter file of the loopback-only network guard (test/setup/), in a fresh private directory: one line per blocked
// attempt; the run fails when there is any. Workers inherit the path through the environment.
if (process.env.NET_GUARD_LOG === undefined) {
  process.env.NET_GUARD_DIR = mkdtempSync(join(tmpdir(), "lpg-net-guard-")); // ours: the global teardown removes it
  process.env.NET_GUARD_LOG = join(process.env.NET_GUARD_DIR, "blocked.log");
}
// The verdict must not depend on the machine (test/setup/env-scrub.ts). A test that needs one of these sets it.
const testEnv = scrubbedEnv(process.env, join(import.meta.dirname, "test/setup/no-aws-config"));
for (const k of Object.keys(process.env)) {
  if (!(k in testEnv)) delete process.env[k];
}
Object.assign(process.env, testEnv);

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["test/setup/net-guard.ts"],
    globalSetup: ["test/setup/net-guard-global.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      thresholds: { lines: 100, functions: 100, branches: 80 },
    },
  },
});
