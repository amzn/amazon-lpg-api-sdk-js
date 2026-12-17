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
// Builds dist/esm (ESM) and dist/cjs (CommonJS), both with declarations, each from a copy of src/ in which every
// <name>.published.ts replaces <name>.ts (so test-only code, such as the client's test base URL hook, is not shipped).
// The CommonJS build compiles its copy of src/ inside a {"type":"commonjs"} scope with module "node16", so TypeScript
// keeps import() as import() (jose is ESM-only: the CommonJS build loads it with import(), so CommonJS callers never
// depend on Node's require(esm)) and refuses a static import of an ESM-only package in CommonJS output (TS1479).
// Usage: node scripts/build.mjs
import { spawnSync } from "node:child_process";
import { cpSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// Resolved like an import, so a hoisted typescript (npm workspaces, a monorepo) is found too.
const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
class CompileError extends Error {}
const run = (args) => {
  const r = spawnSync(process.execPath, [tsc, ...args], { cwd: root, stdio: "inherit" });
  if (r.status !== 0)
    throw new CompileError(`build: tsc ${args.join(" ")} failed (${r.status ?? r.signal ?? r.error})`);
};
const clean = (dir) => rmSync(join(root, dir), { recursive: true, force: true });
const PUBLISHED = ".published.ts";
/** Copies src/ to <dir>/src, each <name>.published.ts moved over its <name>.ts. */
const copySource = (dir) => {
  const src = join(root, dir, "src");
  cpSync(join(root, "src"), src, { recursive: true });
  for (const f of readdirSync(src, { recursive: true, encoding: "utf8" }).filter((p) => p.endsWith(PUBLISHED))) {
    renameSync(join(src, f), join(src, f.slice(0, -PUBLISHED.length) + ".ts"));
  }
};

clean("dist");
clean(".build");
try {
  copySource(".build/esm");
  run(["-p", "tsconfig.esm.json"]);
  copySource(".build/cjs");
  writeFileSync(join(root, ".build/cjs/package.json"), JSON.stringify({ type: "commonjs" }));
  run(["-p", "tsconfig.cjs.json"]);
  writeFileSync(join(root, "dist/cjs/package.json"), JSON.stringify({ type: "commonjs" }));
} catch (e) {
  clean("dist"); // no half-built output
  console.error(e instanceof CompileError ? e.message : e); // tsc printed its errors; anything else with its stack
  process.exitCode = 1;
} finally {
  clean(".build");
}
