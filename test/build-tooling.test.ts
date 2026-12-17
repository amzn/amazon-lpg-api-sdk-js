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
 * The build and test tooling itself: the loopback-only network guard (test/setup/net-guard-core.mjs), checked in a
 * child process so its blocked attempts do not count against this run, and scripts/build.mjs.
 */
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");
const scratch = mkdtempSync(join(tmpdir(), "lpg-build-tooling-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("network guard", () => {
  // Each attempt prints its outcome: the error code, or "ok". Nothing here can leave the host: the guard refuses it
  // before any packet is sent (the addresses are TEST-NET-1 and the .invalid TLD), and the Unix-socket probe that
  // also names a host connects to its path (Node ignores the host then).
  const probe = `
    import dns, { lookup, resolve4 } from "node:dns";
    import http from "node:http";
    import https from "node:https";
    import { createServer, connect, Socket } from "node:net";
    import tls from "node:tls";
    import { promisify } from "node:util";
    const out = {};
    const settle = (name, p) => p.then(() => (out[name] = "ok"), (e) => (out[name] = e.code ?? e.cause?.code ?? String(e)));
    const cb = (fn) => new Promise((res, rej) => fn((e) => (e ? rej(e) : res())));
    const sock = (s) => new Promise((res, rej) => { s.on("connect", () => { s.destroy(); res(); }); s.on("secureConnect", res); s.on("error", rej); });
    const req = (r) => new Promise((res, rej) => r.on("response", (m) => { m.resume(); res(); }).on("error", rej).end());
    const serve = (s) => s.on("error", () => {}).end("HTTP/1.1 204 No Content\\r\\nconnection: close\\r\\n\\r\\n");
    const server = createServer(serve).listen(0, "127.0.0.1");
    await new Promise((r) => server.on("listening", r));
    const port = server.address().port;
    const unix = createServer(serve).listen(process.env.GUARD_SOCKET);
    await new Promise((r) => unix.on("listening", r));
    // IPv6 loopback, where the host has it ("[::1]" is fetch's spelling, "::1" the socket's).
    const v6 = createServer(serve);
    const v6port = await new Promise((r) => v6.on("error", () => r(0)).listen(0, "::1", () => r(v6.address().port)));
    await settle("fetch", fetch("https://192.0.2.1/"));
    await settle("fetchLoopback", fetch("http://127.0.0.1:" + port + "/"));
    await settle("connect", sock(connect(443, "192.0.2.1")));
    await settle("connectLocalhost", sock(connect(port)));
    await settle("connectLoopback", sock(connect(port, "127.0.0.1")));
    // Socket#connect called directly, with positional arguments (net.connect passes an options object).
    await settle("socketPortHost", sock(new Socket().connect(443, "192.0.2.1")));
    await settle("socketPortOnly", sock(new Socket().connect(port)));
    await settle("socketPortHostLoopback", sock(new Socket().connect(port, "127.0.0.1")));
    await settle("socketPathLoopback", sock(new Socket().connect(process.env.GUARD_SOCKET)));
    await settle("tls", sock(tls.connect(443, "192.0.2.1")));
    await settle("http", req(http.request("http://192.0.2.1/")));
    await settle("https", req(https.request("https://lpg.example.invalid/")));
    await settle("httpLoopback", req(http.request("http://127.0.0.1:" + port + "/")));
    await settle("unixSocketLoopback", sock(connect({ path: process.env.GUARD_SOCKET })));
    await settle("unixSocketWithPortLoopback", sock(connect({ path: process.env.GUARD_SOCKET, port: 443 })));
    await settle("unixSocketWithHostLoopback", sock(connect({ path: process.env.GUARD_SOCKET, host: "192.0.2.1", port: 443 })));
    await settle("emptyPathHost", sock(connect({ path: "", host: "192.0.2.1", port: 443 })));
    await settle("lookup", cb((k) => dns.lookup("lpg.example.invalid", k)));
    await settle("namedLookup", cb((k) => lookup("sts.example.invalid", k)));
    await settle("promisesLookup", dns.promises.lookup("example.invalid"));
    await settle("promisifiedLookup", promisify(dns.lookup)("example.invalid"));
    await settle("lookupLoopback", promisify(dns.lookup)("127.0.0.1").then((a) => { if (a.address !== "127.0.0.1") throw new Error(a.address); }));
    await settle("resolve4", cb((k) => resolve4("example.invalid", k)));
    await settle("promisesResolve", dns.promises.resolveTxt("example.invalid"));
    await settle("resolver", cb((k) => new dns.Resolver().resolve6("example.invalid", k)));
    await settle("promisesResolver", new dns.promises.Resolver().reverse("192.0.2.1"));
    if (v6port) {
      await settle("fetchV6Loopback", fetch("http://[::1]:" + v6port + "/"));
      await settle("connectV6Loopback", sock(connect(v6port, "::1")));
    } else out.fetchV6Loopback = out.connectV6Loopback = "ok (no IPv6 on this host)";
    server.close();
    unix.close();
    v6.close();
    console.log(JSON.stringify(out));
  `;

  it(
    "refuses every non-loopback attempt, allows 127.0.0.1 and Unix sockets, and counts each refusal",
    { timeout: 30_000 },
    () => {
      const log = join(scratch, "net-guard.log");
      writeFileSync(log, "");
      const child = spawnSync(
        process.execPath,
        ["--import", join(root, "test/setup/net-guard-core.mjs"), "--input-type=module", "-e", probe],
        {
          env: { ...process.env, NET_GUARD_LOG: log, GUARD_SOCKET: join(scratch, "guard.sock") },
          encoding: "utf8",
          timeout: 25_000,
        },
      );
      expect(child.status, `probe failed:\n${child.stderr}`).toBe(0);
      const out = JSON.parse(child.stdout.trim().split("\n").pop()!) as Record<string, string>;
      const refused = Object.keys(out).filter((k) => !/Loopback$/.test(k));
      expect(Object.fromEntries(Object.entries(out).filter(([k]) => /Loopback$/.test(k)))).toEqual({
        fetchLoopback: "ok",
        connectLoopback: "ok",
        httpLoopback: "ok",
        unixSocketLoopback: "ok",
        unixSocketWithPortLoopback: "ok",
        unixSocketWithHostLoopback: "ok",
        socketPortHostLoopback: "ok",
        socketPathLoopback: "ok",
        lookupLoopback: "ok",
        fetchV6Loopback: expect.stringMatching(/^ok/),
        connectV6Loopback: expect.stringMatching(/^ok/),
      });
      expect(refused.sort()).toEqual(
        [
          "connect",
          "connectLocalhost",
          "emptyPathHost",
          "fetch",
          "http",
          "https",
          "lookup",
          "namedLookup",
          "promisesLookup",
          "promisesResolve",
          "promisesResolver",
          "promisifiedLookup",
          "resolve4",
          "resolver",
          "socketPortHost",
          "socketPortOnly",
          "tls",
        ].sort(),
      );
      for (const k of refused) expect(out[k], k).toBe("ENETGUARD");
      const lines = readFileSync(log, "utf8").split("\n").filter(Boolean);
      expect(lines).toHaveLength(refused.length);
      expect(lines).toContain("NET-GUARD blocked dns to lpg.example.invalid");
      expect(lines).toContain("NET-GUARD blocked socket to localhost");
      expect(lines).toContain("NET-GUARD blocked fetch to 192.0.2.1"); // refused by the fetch wrapper, not only the socket layer
    },
  );

  it(
    "fails the test that made an attempt, the next test after an import-time attempt, and the run",
    { timeout: 60_000 },
    () => {
      const dir = join(scratch, "fixture");
      mkdirSync(dir);
      const setup = (f: string) => JSON.stringify(join(root, "test/setup", f));
      writeFileSync(
        join(dir, "vitest.config.mjs"),
        `export default { test: { include: ["*.fixture.test.mjs"], globals: true, setupFiles: [${setup("net-guard.ts")}], globalSetup: [${setup("net-guard-global.ts")}] } };\n`,
      );
      writeFileSync(
        join(dir, "in-test.fixture.test.mjs"),
        `it("swallows a refused fetch", async () => { await fetch("https://192.0.2.1/").catch(() => {}); });\nit("is clean", () => {});\n`,
      );
      writeFileSync(
        join(dir, "import-time.fixture.test.mjs"),
        `await fetch("https://192.0.2.2/").catch(() => {});\nit("first test", () => {});\nit("second test", () => {});\n`,
      );
      const run = (log: string) =>
        spawnSync(
          process.execPath,
          [
            join(root, "node_modules/vitest/vitest.mjs"),
            "run",
            "--root",
            dir,
            "--config",
            join(dir, "vitest.config.mjs"),
          ],
          {
            env: { ...process.env, NET_GUARD_LOG: log, NO_COLOR: "1", FORCE_COLOR: "0" },
            encoding: "utf8",
            timeout: 50_000,
          },
        );
      const r = run(join(dir, "blocked.log"));
      // Build hosts can force colour; compare the plain text.
      const out = (r.stdout + r.stderr).replace(/\x1b\[[0-9;]*m/g, "");
      expect(r.status, out).toBe(1);
      expect(out).toMatch(
        /swallows a refused fetch[\s\S]*1 non-loopback network attempt\(s\): NET-GUARD blocked fetch to 192\.0\.2\.1/,
      );
      expect(out).toMatch(
        /first test[\s\S]*before this test \(import time, beforeAll, or async work an earlier test left running\): NET-GUARD blocked fetch to 192\.0\.2\.2/,
      );
      expect(out).toMatch(/Tests {2}2 failed \| 2 passed \(4\)/);
      // The failures are the right tests: the one that fetched, and the first test after the import-time fetch.
      expect(out).toMatch(/FAIL\s+in-test\.fixture\.test\.mjs > swallows a refused fetch/);
      expect(out).toMatch(/FAIL\s+import-time\.fixture\.test\.mjs > first test/);
      expect(out).not.toMatch(/FAIL\s+\S+ > (is clean|second test)/);
      expect(out).toContain("NET-GUARD blocked=2");
    },
  );

  it("fails the run on its own when an attempt is made outside every test (afterAll)", { timeout: 60_000 }, () => {
    const dir = join(scratch, "fixture-after-all");
    mkdirSync(dir);
    const setup = (f: string) => JSON.stringify(join(root, "test/setup", f));
    writeFileSync(
      join(dir, "vitest.config.mjs"),
      `export default { test: { include: ["*.fixture.test.mjs"], globals: true, setupFiles: [${setup("net-guard.ts")}], globalSetup: [${setup("net-guard-global.ts")}] } };\n`,
    );
    writeFileSync(
      join(dir, "after-all.fixture.test.mjs"),
      `it("passes", () => {});\nafterAll(async () => { await fetch("https://192.0.2.3/").catch(() => {}); });\n`,
    );
    const r = spawnSync(
      process.execPath,
      [join(root, "node_modules/vitest/vitest.mjs"), "run", "--root", dir, "--config", join(dir, "vitest.config.mjs")],
      {
        env: { ...process.env, NET_GUARD_LOG: join(dir, "blocked.log"), NO_COLOR: "1", FORCE_COLOR: "0" },
        encoding: "utf8",
        timeout: 50_000,
      },
    );
    const out = (r.stdout + r.stderr).replace(/\x1b\[[0-9;]*m/g, "");
    expect(out).toMatch(/Tests {2}1 passed \(1\)/);
    expect(out).toContain("NET-GUARD blocked=1 (NET-GUARD blocked fetch to 192.0.2.3)");
    expect(r.status, out).toBe(1);
  });
});

describe("scripts/build.mjs", () => {
  // A package with typescript hoisted to the parent directory (npm workspaces): nothing under pkg/node_modules.
  const fixture = (name: string, source: string) => {
    const dir = join(scratch, name);
    const pkgDir = join(dir, "pkg");
    mkdirSync(join(pkgDir, "src"), { recursive: true });
    symlinkSync(join(root, "node_modules"), join(dir, "node_modules"), "dir");
    cpSync(join(root, "scripts"), join(pkgDir, "scripts"), { recursive: true });
    for (const f of ["tsconfig.base.json", "tsconfig.esm.json", "tsconfig.cjs.json"])
      cpSync(join(root, f), join(pkgDir, f));
    writeFileSync(join(pkgDir, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(join(pkgDir, "src/index.ts"), source);
    return pkgDir;
  };
  const build = (pkgDir: string) =>
    spawnSync(process.execPath, [join(pkgDir, "scripts/build.mjs")], {
      cwd: pkgDir,
      encoding: "utf8",
      timeout: 60_000,
    });

  it("finds a hoisted typescript and writes both builds", { timeout: 70_000 }, () => {
    const pkgDir = fixture("build-ok", "export const answer: number = 42;\n");
    expect(existsSync(join(pkgDir, "node_modules"))).toBe(false);
    const r = build(pkgDir);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(readFileSync(join(pkgDir, "dist/esm/index.js"), "utf8")).toContain("export const answer = 42;");
    expect(readFileSync(join(pkgDir, "dist/cjs/index.js"), "utf8")).toContain("exports.answer = 42;");
    expect(existsSync(join(pkgDir, "dist/cjs/index.d.ts"))).toBe(true);
    expect(JSON.parse(readFileSync(join(pkgDir, "dist/cjs/package.json"), "utf8"))).toEqual({ type: "commonjs" });
    expect(existsSync(join(pkgDir, ".build"))).toBe(false);
  });

  it("fails on a type error and leaves neither dist/ nor .build/ behind", { timeout: 70_000 }, () => {
    const pkgDir = fixture("build-fails", 'export const answer: number = "42";\n');
    const r = build(pkgDir);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("TS2322");
    expect(r.stderr).toContain("build: tsc -p tsconfig.esm.json failed (2)");
    expect(existsSync(join(pkgDir, "dist"))).toBe(false);
    expect(existsSync(join(pkgDir, ".build"))).toBe(false);
  });

  it("cleans up when the CommonJS build fails after the ESM build passed", { timeout: 70_000 }, () => {
    // Valid ESM, refused in CommonJS output: a static import of an ESM-only package (TS1479).
    const pkgDir = fixture(
      "build-fails-cjs",
      'import { compactDecrypt } from "jose";\nexport const f = compactDecrypt;\n',
    );
    const r = build(pkgDir);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("TS1479");
    expect(r.stderr).toContain("build: tsc -p tsconfig.cjs.json failed (2)");
    expect(existsSync(join(pkgDir, "dist"))).toBe(false);
    expect(existsSync(join(pkgDir, ".build"))).toBe(false);
  });

  it(
    "compiles each <name>.published.ts in place of <name>.ts, in both builds, and leaves src/ alone",
    { timeout: 70_000 },
    () => {
      const pkgDir = fixture("build-published", 'export { hook } from "./util/hook.js";\n');
      mkdirSync(join(pkgDir, "src/util"));
      writeFileSync(join(pkgDir, "src/util/hook.ts"), 'export const hook: string = "source";\n');
      writeFileSync(join(pkgDir, "src/util/hook.published.ts"), 'export const hook: string = "published";\n');
      const r = build(pkgDir);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      for (const b of ["esm", "cjs"]) {
        expect(readFileSync(join(pkgDir, `dist/${b}/util/hook.js`), "utf8")).toContain('"published"');
        expect(readdirSync(join(pkgDir, `dist/${b}/util`)).sort()).toEqual(["hook.d.ts", "hook.js"]);
      }
      expect(readFileSync(join(pkgDir, "src/util/hook.ts"), "utf8")).toContain('"source"');
      expect(existsSync(join(pkgDir, ".build"))).toBe(false);
    },
  );
});
