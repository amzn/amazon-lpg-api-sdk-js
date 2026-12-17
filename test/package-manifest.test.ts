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
 * package.json and package-lock.json: the lock installs from the public registry (every `resolved` URL on
 * registry.npmjs.org), NOTICE names the lock's runtime packages, the version is the same everywhere it is written,
 * runtime dependencies are caret ranges and dev dependencies exact pins.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

type LockEntry = { resolved?: unknown; dev?: boolean; devOptional?: boolean; license?: string };
type Manifest = { packages?: Record<string, LockEntry>; dependencies?: object; devDependencies?: object };
const read = (file: string): Manifest =>
  JSON.parse(readFileSync(join(import.meta.dirname, "..", file), "utf8")) as Manifest;

/** True for an https URL on the public npm registry. */
function onPublicRegistry(url: unknown): boolean {
  const u = typeof url === "string" && URL.canParse(url) ? new URL(url) : undefined;
  return u?.protocol === "https:" && u.host === "registry.npmjs.org";
}

/** Lock entries a public checkout could not install: a `resolved` URL off the registry. */
function lockProblems(lock: Manifest): string[] {
  const problems: string[] = [];
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    if (entry.resolved !== undefined && !onPublicRegistry(entry.resolved)) {
      problems.push(`${key}: ${JSON.stringify(entry.resolved)}`);
    }
  }
  return problems;
}

describe("package-lock.json installs from the public registry", () => {
  it("has no resolved URL off registry.npmjs.org", () => {
    // The lock as written today has no `resolved` (integrity only): the URL check guards a later regeneration.
    const lock = read("package-lock.json");
    expect(Object.keys(lock.packages ?? {}).length).toBeGreaterThan(1);
    expect(lockProblems(lock)).toEqual([]);
  });

  it("the check flags another host, http and a look-alike host", () => {
    const ok = { "node_modules/a": { resolved: "https://registry.npmjs.org/a/-/a-1.0.0.tgz" }, "node_modules/b": {} };
    expect(lockProblems({ packages: ok })).toEqual([]);
    const bad = {
      packages: {
        "node_modules/a": { resolved: "https://npm.internal.example/a/-/a-1.0.0.tgz" },
        "node_modules/b": { resolved: "http://registry.npmjs.org/b/-/b-1.0.0.tgz" },
        "node_modules/c": { resolved: "https://registry.npmjs.org.example/c/-/c-1.0.0.tgz" },
      },
    };
    expect(lockProblems(bad)).toEqual([
      'node_modules/a: "https://npm.internal.example/a/-/a-1.0.0.tgz"',
      'node_modules/b: "http://registry.npmjs.org/b/-/b-1.0.0.tgz"',
      'node_modules/c: "https://registry.npmjs.org.example/c/-/c-1.0.0.tgz"',
    ]);
  });
});

/** The package name of a lock key (`node_modules/a/node_modules/@s/b` is `@s/b`). */
const packageName = (key: string) => key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);

/**
 * The runtime packages of the lock (not dev) that no NOTICE line `- <name or @scope/*> (<SPDX licence>): ...` names
 * with the lock's licence, as `name (licence)`.
 */
function unattributed(lock: Manifest, notice: string): string[] {
  const lines = [...notice.matchAll(/^- (\S+) \(([^)]+)\): \S/gm)].map(([, pattern, licence]) => ({
    pattern,
    licence,
  }));
  const covers = (pattern: string, name: string) =>
    pattern.endsWith("/*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern;
  const missing = new Set<string>();
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    if (key === "" || entry.dev === true || entry.devOptional === true) continue;
    const name = packageName(key);
    if (!lines.some((l) => covers(l.pattern, name) && l.licence === entry.license))
      missing.add(`${name} (${entry.license})`);
  }
  return [...missing].sort();
}

describe("NOTICE names every runtime dependency of the lock, with its licence", () => {
  it("covers the lock's runtime closure", () => {
    const notice = readFileSync(join(import.meta.dirname, "..", "NOTICE"), "utf8");
    expect(unattributed(read("package-lock.json"), notice)).toEqual([]);
  });

  it("the check flags a missing package, a wrong licence and a scope it does not name; dev packages need no line", () => {
    const notice = "- a (MIT): Copyright A\n- @s/* (Apache-2.0): Copyright S\n";
    const lock: Manifest = {
      packages: {
        "": { license: "Apache-2.0" },
        "node_modules/a": { license: "MIT" },
        "node_modules/@s/one": { license: "Apache-2.0" },
        "node_modules/x/node_modules/@s/two": { license: "MIT" },
        "node_modules/@sx/three": { license: "Apache-2.0" },
        "node_modules/b": { license: "ISC" },
        "node_modules/dev-only": { license: "ISC", dev: true },
        "node_modules/optional-dev": { license: "ISC", devOptional: true },
      },
    };
    expect(unattributed(lock, notice)).toEqual(["@s/two (MIT)", "@sx/three (Apache-2.0)", "b (ISC)"]);
  });
});

describe("dependency policy (package.json)", () => {
  it("runtime dependencies are caret ranges (apps share one copy) and dev dependencies exact pins", () => {
    const pkg = read("package.json");
    expect(Object.keys(pkg.dependencies ?? {})).not.toHaveLength(0);
    for (const [name, range] of Object.entries(pkg.dependencies ?? {})) {
      expect(range, name).toMatch(/^\^\d+\.\d+\.\d+$/);
    }
    for (const [name, version] of Object.entries(pkg.devDependencies ?? {})) {
      expect(version, name).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });
});

describe("npm test checks the format and the lint rules", () => {
  it("pretest runs format:check and lint first, and format:check checks the files format rewrites", () => {
    const { scripts } = JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(scripts.pretest).toMatch(/^npm run format:check && npm run lint && /);
    expect(scripts.lint).toBe("eslint .");
    expect(scripts.format).toMatch(/^prettier --write /);
    expect(scripts["format:check"]).toBe(scripts.format.replace("--write", "--check"));
  });
});

/** Every place the SDK version is written, as `[place, version or undefined]`. */
function versionPlaces(dir: string): [string, string | undefined][] {
  const text = (file: string) => readFileSync(join(dir, file), "utf8");
  const pkg = JSON.parse(text("package.json")) as { version?: string };
  const lock = JSON.parse(text("package-lock.json")) as {
    version?: string;
    packages?: Record<string, { version?: string }>;
  };
  const constant = (file: string) => {
    const found = [...text(file).matchAll(/^export const SDK_VERSION = "([^"]*)";$/gm)].map((m) => m[1]);
    return found.length === 1 ? found[0] : `${found.length} SDK_VERSION lines`;
  };
  return [
    ["package.json version", pkg.version],
    ["package-lock.json version", lock.version],
    ['package-lock.json packages[""].version', lock.packages?.[""]?.version],
    ["src/config/config.ts SDK_VERSION", constant("src/config/config.ts")],
    ["etc/lpg-api-sdk.api.md SDK_VERSION", constant("etc/lpg-api-sdk.api.md")],
  ];
}

/** The places whose version is not package.json's. */
function versionDisagreements(places: [string, string | undefined][]): string[] {
  const want = places[0]?.[1];
  return places
    .filter(([, v]) => v !== want)
    .map(([place, v]) => `${place} is ${JSON.stringify(v)}, not ${JSON.stringify(want)}`);
}

describe("the version is the same everywhere it is written", () => {
  it("package.json, both lock fields, SDK_VERSION and the API report agree, on an X.Y.Z version", () => {
    const places = versionPlaces(join(import.meta.dirname, ".."));
    expect(places[0]?.[1]).toMatch(/^\d+\.\d+\.\d+$/);
    expect(versionDisagreements(places)).toEqual([]);
  });

  it("the check names each place that disagrees", () => {
    const places: [string, string | undefined][] = [
      ["package.json version", "1.2.3"],
      ["package-lock.json version", "1.2.3"],
      ['package-lock.json packages[""].version', undefined],
      ["src/config/config.ts SDK_VERSION", "1.2.2"],
      ["etc/lpg-api-sdk.api.md SDK_VERSION", "2 SDK_VERSION lines"],
    ];
    expect(versionDisagreements(places)).toEqual([
      'package-lock.json packages[""].version is undefined, not "1.2.3"',
      'src/config/config.ts SDK_VERSION is "1.2.2", not "1.2.3"',
      'etc/lpg-api-sdk.api.md SDK_VERSION is "2 SDK_VERSION lines", not "1.2.3"',
    ]);
  });
});
