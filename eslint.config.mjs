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
// ESLint: the recommended rules of ESLint and typescript-eslint, plus three type-aware promise rules: a promise nobody
// awaits or handles (no-floating-promises; an un-awaited `expect(...).rejects` passes whatever the promise does), a
// promise passed where a plain callback or a condition is expected (no-misused-promises), and an `await` on a value
// that is not a promise (await-thenable). Formatting is Prettier's job (prettier.config.mjs); no rule here is about
// layout or naming.
import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig(
  // Generated directories; keep in step with .gitignore, which Prettier reads itself.
  globalIgnores(["build/", "dist/", "coverage/", "temp/", ".build/"]),
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    // An eslint-disable comment that no longer suppresses anything fails the lint, so none goes stale.
    linterOptions: { reportUnusedDisableDirectives: "error" },
    languageOptions: { globals: globals.node },
    rules: {
      // The validators and redactors match C0 control characters (NUL, ESC, ...) on purpose.
      "no-control-regex": "off",
      // A leading underscore marks a parameter kept for the signature (argsIgnorePattern); a member pulled out of
      // `{ x, ...rest }` only to drop it is allowed (ignoreRestSiblings).
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", ignoreRestSiblings: true }],
    },
  },
  {
    // The TypeScript files tsconfig.json type-checks (src, test and the vitest configs). A new TypeScript file
    // outside tsconfig.json's include fails here ("not found by the project service").
    files: ["**/*.ts", "**/*.mts", "**/*.cts"],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
    },
  },
  {
    // Tests read parsed JSON payloads as loosely typed records.
    files: ["test/**"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
);
