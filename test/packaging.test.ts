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
 * The package as a consumer gets it (npm test builds dist/ first): what the npm tarball holds, the same public names
 * from the ESM and CommonJS entry points (resolved through package.json `exports`), the CommonJS entry with
 * require(esm) turned off, and the declarations under `tsc --strict` for both module systems.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as source from "../src/index.js";
import type { Transport } from "../src/http/transport.js";
import { FakeGateway } from "./setup/fake-gateway.js";

const root = join(import.meta.dirname, "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name: string };
/** A consumer project with the package linked into its node_modules (as npm installs it, by name). */
let app: string;
beforeAll(() => {
  app = mkdtempSync(join(tmpdir(), "lpg-consumer-"));
  const scope = join(app, "node_modules", ...pkg.name.split("/").slice(0, -1));
  mkdirSync(scope, { recursive: true });
  symlinkSync(root, join(app, "node_modules", pkg.name), "dir");
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "consumer", private: true, type: "module" }));
});
afterAll(() => rmSync(app, { recursive: true, force: true }));

const node = (args: string[], cwd = app) =>
  spawnSync(process.execPath, args, { cwd, encoding: "utf8", timeout: 30_000 });

describe("npm pack", () => {
  it(
    "ships dist (both builds, with declarations), README, LICENSE and NOTICE; no sources, tests, scripts or build config",
    { timeout: 60_000 },
    () => {
      const r = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
        cwd: root,
        encoding: "utf8",
        timeout: 50_000,
      });
      expect(r.status, r.stderr).toBe(0);
      const files = (JSON.parse(r.stdout) as { files: { path: string }[] }[])[0].files.map((f) => f.path);
      for (const f of [
        "package.json",
        "README.md",
        "LICENSE",
        "NOTICE",
        "dist/esm/index.js",
        "dist/esm/index.d.ts",
        "dist/cjs/index.js",
        "dist/cjs/index.d.ts",
        "dist/cjs/package.json",
      ]) {
        expect(files, f).toContain(f);
      }
      expect(files.filter((f) => !/^(dist\/(esm|cjs)\/|package\.json$|README\.md$|LICENSE$|NOTICE$)/.test(f))).toEqual(
        [],
      );
      expect(files.filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts"))).toEqual([]);
    },
  );
});

describe("the published build has no test hook (scripts/build.mjs, src/client/base-url-override.published.ts)", () => {
  const builds = ["esm", "cjs"] as const;
  const load = async (build: (typeof builds)[number] | "src"): Promise<typeof source> =>
    build === "src"
      ? source
      : build === "esm"
        ? ((await import(pathToFileURL(join(root, "dist/esm/index.js")).href)) as typeof source)
        : (createRequire(import.meta.url)(join(root, "dist/cjs/index.js")) as typeof source);

  it("no file in dist/ holds the hook's key or is named after the published variant", () => {
    for (const build of builds) {
      for (const f of readdirSync(join(root, "dist", build), { recursive: true, encoding: "utf8" })) {
        expect(f).not.toContain(".published");
        if (/\.[cm]?[jt]s$/.test(f))
          expect(readFileSync(join(root, "dist", build, f), "utf8"), f).not.toMatch(
            /TEST_BASE_URL|["'`]testBaseUrl["'`]/,
          );
      }
    }
  });

  // The source honours the key (so the key below is the hook's); both builds send to the endpoint whatever it holds.
  it.each([
    ["src", "http://127.0.0.1:9/v1.1/offers/o1"],
    ...builds.map((b) => [b, "https://lending-na-beta.amazonservices.com/v1.1/offers/o1"]),
  ])("%s: a client whose lpg config carries the hook's key sends to %s", { timeout: 30_000 }, async (build, url) => {
    const { LendingPartnerGatewayClient } = await load(build as "src");
    const g = new FakeGateway().on("GET", "/v1.1/offers/o1", { json: '{"offerId":"o1"}' });
    const urls: string[] = [];
    const transport: Transport = async (r, o) => (urls.push(r.url), g.transport(r, o));
    const config = g.config({ transport });
    const lpg = Object.assign({ ...config.lpg }, { [Symbol.for(`${pkg.name}/testBaseUrl`)]: "http://127.0.0.1:9" });
    await (await LendingPartnerGatewayClient.create({ ...config, lpg })).getOffer("o1");
    expect(urls).toEqual([url]);
  });
});

describe("dependencies", () => {
  it("every package the built code imports is node: built-in or a runtime dependency (not a dev dependency)", () => {
    const deps = Object.keys(
      (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { dependencies: Record<string, string> })
        .dependencies,
    );
    const imported = new Set<string>();
    for (const build of ["esm", "cjs"]) {
      for (const f of readdirSync(join(root, "dist", build), { recursive: true, encoding: "utf8" }).filter((p) =>
        p.endsWith(".js"),
      )) {
        const text = readFileSync(join(root, "dist", build, f), "utf8");
        for (const m of text.matchAll(/(?:from |import\(|require\()"([^".][^"]*)"/g)) imported.add(m[1]);
      }
    }
    const packages = [...imported]
      .filter((s) => !s.startsWith("node:"))
      .map((s) => (s.startsWith("@") ? s.split("/").slice(0, 2).join("/") : s.split("/")[0]));
    expect([...new Set(packages)].sort()).toEqual([...deps].sort());
  });
});

describe("entry points", () => {
  const names = Object.keys(source).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  it(
    "ESM import and CommonJS require of the package name give the same public names as src/index.ts",
    { timeout: 60_000 },
    () => {
      const script = `import * as esm from ${JSON.stringify(pkg.name)};
import { createRequire } from "node:module";
const cjs = createRequire(import.meta.url)(${JSON.stringify(pkg.name)});
const sorted = (o) => Object.keys(o).filter((k) => k !== "default" && k !== "module.exports").sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
console.log(JSON.stringify({ esm: sorted(esm), cjs: sorted(cjs), sameClass: esm.LPGError === cjs.LPGError }));`;
      writeFileSync(join(app, "names.mjs"), script);
      const r = node(["names.mjs"]);
      expect(r.status, r.stderr).toBe(0);
      const out = JSON.parse(r.stdout) as { esm: string[]; cjs: string[]; sameClass: boolean };
      expect(out.esm).toEqual(names);
      expect(out.cjs).toEqual(names);
      expect(out.sameClass).toBe(false); // two copies; errors and Decimals still work across them (see their tests)
    },
  );

  it(
    "the CommonJS entry loads with require(esm) turned off (jose is loaded with import())",
    { timeout: 60_000 },
    () => {
      writeFileSync(
        join(app, "cjs.cjs"),
        `const sdk = require(${JSON.stringify(pkg.name)});
const { publicKey } = require("node:crypto").generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
// encryptBankAccountNumber loads jose, the ESM-only dependency.
sdk.encryptBankAccountNumber(pem, "123456789").then((jwe) => console.log(typeof sdk.LendingPartnerGatewayClient.create, sdk.isKnown(sdk.LoanStatus, "ACTIVE"), sdk.isKnown(sdk.LoanStatus, "NEW_STATUS"), jwe.split(".").length));`,
      );
      const r = node(["--no-experimental-require-module", "cjs.cjs"]);
      expect([r.status, r.stdout.trim()], r.stderr).toEqual([0, "function true false 5"]);
    },
  );

  it.each([
    ["ESM", `await import(${JSON.stringify(pkg.name)});`],
    ["CommonJS", `(await import("node:module")).createRequire(import.meta.url)(${JSON.stringify(pkg.name)});`],
  ])(
    "%s: loading the package has no side effects: no globals or prototype members added, and none of the AWS, proxy or LPG environment variables read (or listed) before a call",
    { timeout: 60_000 },
    (_n, load) => {
      writeFileSync(
        join(app, "side.mjs"),
        `const shared = { globalThis, "Object.prototype": Object.prototype, "Array.prototype": Array.prototype, "BigInt.prototype": BigInt.prototype, "Promise.prototype": Promise.prototype, JSON };
const keys = () => Object.entries(shared).flatMap(([n, o]) => Reflect.ownKeys(o).map((k) => n + "." + String(k)));
const before = new Set(keys());
const seen = (k) => { if (typeof k === "string") globalThis.__read = [...(globalThis.__read ?? []), k]; };
process.env = new Proxy(process.env, {
  get(t, k) { seen(k); return Reflect.get(t, k); },
  has(t, k) { seen(k); return Reflect.has(t, k); },
  ownKeys(t) { seen("*"); return Reflect.ownKeys(t); },
});
${load}
const added = keys().filter((k) => !before.has(k) && k !== "globalThis.__read");
// Node reads its own variables while loading modules; only the ones the SDK uses at run time count here.
const read = (globalThis.__read ?? []).filter((k) => /^(aws_|lpg|https?_proxy$|no_proxy$|node_use_env_proxy$|\\*$)/i.test(k));
console.log(JSON.stringify({ added, read }));`,
      );
      const r = node(["side.mjs"]);
      expect(r.status, r.stderr).toBe(0);
      expect(JSON.parse(r.stdout)).toEqual({ added: [], read: [] });
    },
  );
});

describe("declarations under tsc --strict", () => {
  const USE = (
    spec: string,
  ) => `import { LendingPartnerGatewayClient, LoanStatus, isKnown, LPGRequestHandler, type Loan, type RequestHandler } from ${JSON.stringify(spec)};
declare const loan: Loan;
export const known: boolean = isKnown(LoanStatus, loan.loanStatus);
if (isKnown(LoanStatus, loan.loanStatus)) { const s: (typeof LoanStatus)[number] = loan.loanStatus; void s; }
declare const lpg: LPGRequestHandler;
export const h: RequestHandler = lpg;
export const c: Promise<LendingPartnerGatewayClient> = LendingPartnerGatewayClient.create({} as never);`;

  /** Diagnostics per consumer file, from one program over all three (one type check of the declarations). */
  let diagnostics: (file: string) => string[];
  beforeAll(() => {
    writeFileSync(join(app, "consumer.mts"), USE(pkg.name));
    writeFileSync(join(app, "consumer.cts"), USE(pkg.name));
    writeFileSync(
      join(app, "wrong.mts"),
      `import { isKnown, LoanStatus } from ${JSON.stringify(pkg.name)};\nisKnown(LoanStatus, 42);`,
    );
    const files = ["consumer.mts", "consumer.cts", "wrong.mts"].map((f) => join(app, f));
    const program = ts.createProgram(files, {
      strict: true,
      noEmit: true,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      target: ts.ScriptTarget.ES2022,
      types: ["node"],
      typeRoots: [join(root, "node_modules/@types")],
    });
    const all = ts.getPreEmitDiagnostics(program);
    const text = (d: ts.Diagnostic) =>
      `${d.file ? d.file.fileName.replace(root, "<pkg>") + ": " : ""}TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`;
    // Every diagnostic not in wrong.mts counts (an error inside the package's .d.ts files, or an options error, too).
    diagnostics = (file) =>
      all
        .filter((d) =>
          file === "*" ? d.file?.fileName !== join(app, "wrong.mts") : d.file?.fileName === join(app, file),
        )
        .map(text);
  }, 120_000);

  it("ESM (.mts) and CommonJS (.cts) consumers type-check against the package", () => {
    expect(diagnostics("*")).toEqual([]);
  });

  it("a wrong argument is a type error (the declarations are not `any`)", () => {
    expect(diagnostics("wrong.mts").map((d) => /TS\d+/.exec(d)?.[0])).toEqual(["TS2345"]);
  });
});

describe("the package's own require resolution", () => {
  it(
    "package.json `exports` maps require to the CommonJS build and import to the ESM build",
    { timeout: 60_000 },
    () => {
      expect(createRequire(join(app, "x.cjs")).resolve(pkg.name)).toBe(join(root, "dist/cjs/index.js"));
      writeFileSync(join(app, "resolve.mjs"), `console.log(import.meta.resolve(${JSON.stringify(pkg.name)}));`);
      const r = node(["resolve.mjs"]);
      expect([r.status, r.stdout.trim()], r.stderr).toEqual([0, `file://${join(root, "dist/esm/index.js")}`]);
    },
  );
});
