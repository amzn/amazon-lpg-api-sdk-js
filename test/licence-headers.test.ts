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
 * Every source file of the repository (src/, test/, scripts/ and the root's config files) starts with the Apache-2.0
 * header the LPG Java SDK's files carry; shell scripts carry the shorter form (a copyright line and an
 * SPDX-License-Identifier line).
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");
/** Build output, installed packages and other generated directories: not source. */
const GENERATED = new Set([".build", ".git", "build", "coverage", "dist", "node_modules", "temp"]);
const CODE = /\.(c|m)?(j|t)s$/;
const INDEX = readFileSync(join(root, "src/index.ts"), "utf8");
/** The header, as src/index.ts starts (the first test pins its text). */
const HEADER = INDEX.slice(0, INDEX.indexOf(" */\n") + 4);
const SHELL_HEADER =
  "#\n# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.\n# SPDX-License-Identifier: Apache-2.0\n";

/** The source files under `dir` (relative paths) that lack their header. */
function missingHeaders(dir: string): string[] {
  // Generated directories are skipped before they are read, so the walk does not depend on what other tests are writing.
  const files = readdirSync(dir, { encoding: "utf8" })
    .filter((f) => !GENERATED.has(f))
    .flatMap((f) =>
      statSync(join(dir, f)).isDirectory()
        ? readdirSync(join(dir, f), { recursive: true, encoding: "utf8" }).map((g) => join(f, g))
        : [f],
    );
  return files
    .filter((f) => {
      if (CODE.test(f)) return !readFileSync(join(dir, f), "utf8").startsWith(HEADER);
      if (f.endsWith(".sh"))
        return !readFileSync(join(dir, f), "utf8").split("\n").slice(0, 8).join("\n").includes(SHELL_HEADER.slice(2));
      return false;
    })
    .sort();
}

describe("licence headers", () => {
  const scratch = mkdtempSync(join(tmpdir(), "lpg-headers-"));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  it("the header is the Java SDK's Apache-2.0 block", () => {
    expect(HEADER).toMatch(
      /^\/\*\n \* Copyright Amazon\.com, Inc\. or its affiliates\. All Rights Reserved\.\n \*\n \* Licensed under the Apache License, Version 2\.0 \(the "License"\)\.\n[^]* \* limitations under the License\.\n \*\/\n$/,
    );
  });

  it("every source file in the repository has it", () => {
    expect(missingHeaders(root)).toEqual([]);
  });

  it("the check flags a file without it, or with it below the first line, and skips generated directories", () => {
    mkdirSync(join(scratch, "src"));
    mkdirSync(join(scratch, "dist"));
    mkdirSync(join(scratch, "scripts"));
    writeFileSync(join(scratch, "src/ok.ts"), HEADER + "export {};\n");
    writeFileSync(join(scratch, "src/none.mjs"), "export {};\n");
    writeFileSync(join(scratch, "src/late.ts"), "// first\n" + HEADER);
    writeFileSync(join(scratch, "dist/out.js"), "export {};\n");
    writeFileSync(join(scratch, "scripts/ok.sh"), "#!/bin/sh\n" + SHELL_HEADER + "true\n");
    writeFileSync(join(scratch, "scripts/none.sh"), "#!/bin/sh\ntrue\n");
    writeFileSync(join(scratch, "notes.md"), "no header needed\n");
    expect(missingHeaders(scratch)).toEqual(["scripts/none.sh", "src/late.ts", "src/none.mjs"]);
  });
});
