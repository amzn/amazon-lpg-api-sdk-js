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
 * Endpoints, API versions and URL segments are the Java SDK's values (enums in com.amazon.lending.config: LPGEndpoint,
 * ApiVersion, Resource, Operation; copied from the Java source), the SDK version header follows package.json, and the
 * ESM and CommonJS builds load. Also the test environment the vitest config sets up (Node floor, env scrub).
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ApiVersion,
  LPGEndpoint,
  Operation,
  PRODUCTION_ENDPOINTS,
  Resource,
  SDK_VERSION,
  SDK_VERSION_HEADER_VALUE,
} from "../src/config/config.js";
import { scrubbedEnv } from "./setup/env-scrub.js";

describe("LPGEndpoint (Java LPGEndpoint)", () => {
  it("has exactly the Java endpoints, URLs and SigV4 regions, in order", () => {
    expect(Object.entries(LPGEndpoint)).toEqual([
      ["NA_PROD", { url: "https://lending-na.amazonservices.com", region: "us-east-1" }],
      ["EU_PROD", { url: "https://lending-eu.amazonservices.com", region: "eu-west-1" }],
      ["AP_PROD", { url: "https://lending-fe.amazonservices.com", region: "ap-northeast-1" }],
      ["NA_TEST", { url: "https://lending-na-gamma.amazonservices.com", region: "us-east-1" }],
      ["EU_TEST", { url: "https://lending-eu-gamma.amazonservices.com", region: "eu-west-1" }],
      ["AP_TEST", { url: "https://lending-fe-gamma.amazonservices.com", region: "ap-northeast-1" }],
      ["NA_BETA", { url: "https://lending-na-beta.amazonservices.com", region: "us-west-2" }],
    ]);
  });

  it("production endpoints are the three *_PROD ones (Java DefaultLendingPartnerGatewayClient testCollectionUrl)", () => {
    expect([...PRODUCTION_ENDPOINTS]).toEqual(["NA_PROD", "EU_PROD", "AP_PROD"]);
    expect(Object.keys(LPGEndpoint).filter((k) => k.endsWith("_PROD"))).toEqual([...PRODUCTION_ENDPOINTS]);
  });
});

describe("immutability (Java enums cannot change at runtime)", () => {
  it("every exported table and endpoint is frozen", () => {
    for (const t of [LPGEndpoint, PRODUCTION_ENDPOINTS, ApiVersion, Resource, Operation, ...Object.values(LPGEndpoint)])
      expect(Object.isFrozen(t)).toBe(true);
    expect(() => {
      (LPGEndpoint.NA_TEST as { url: string }).url = LPGEndpoint.NA_PROD.url;
    }).toThrow(TypeError);
    expect(() => (PRODUCTION_ENDPOINTS as string[]).pop()).toThrow(TypeError);
  });
});

describe("URL segments", () => {
  it.each([
    ["ApiVersion (Java ApiVersion)", ApiVersion, { V1: "v1", V1_1: "v1.1" }],
    [
      "Resource (Java Resource)",
      Resource,
      {
        OFFER: "offers",
        APPLICATION: "applications",
        ACCOUNT_LOCK: "accountlock",
        CREDIT_APPROVAL: "creditapprovals",
        LOAN: "loans",
        REPAYMENT_SCHEDULE: "repaymentschedules",
        LENDER_PORTFOLIO_DATA: "portfoliodata",
        LENDER_CREDIT_APPROVAL_DATA: "creditapprovaldata",
        LENDER_LOAN_DATA: "loandata",
        LOAN_REPAYMENT_DETAIL: "loanrepaymentdetail",
      },
    ],
    [
      "Operation (Java Operation; lower-case 'and' as in Java)",
      Operation,
      {
        VERIFY: "verify",
        REDIRECT: "redirect",
        GENERATE_PERFORMANCE_DATA_AUTH_TOKEN: "generatePerformanceDataAuthToken",
        VERIFY_WITH_LOCK_AND_CONFIRM: "verifyWithLockandConfirm",
        REPAYMENT_CALCULATION_METADATA: "repaymentCalculationMetadata",
      },
    ],
  ])("%s", (_name, actual, expected) => {
    expect(Object.entries(actual)).toEqual(Object.entries(expected));
  });
});

describe("SDK version header", () => {
  const pkg = JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")) as { version: string };

  it("SDK_VERSION is package.json's version and the header value is `<version>-js`", () => {
    expect(SDK_VERSION).toBe(pkg.version);
    expect(SDK_VERSION_HEADER_VALUE).toBe(`${pkg.version}-js`);
  });

  it("the header value is one LPG's version recorder keeps (semver with a suffix, at most 32 characters)", () => {
    expect(SDK_VERSION_HEADER_VALUE).toMatch(/^\d+\.\d+\.\d+(-[A-Za-z0-9.]+)?$/);
    expect(SDK_VERSION_HEADER_VALUE.length).toBeLessThanOrEqual(32);
  });
});

describe("build output (npm test builds dist/ first)", () => {
  const root = join(import.meta.dirname, "..");

  it("the ESM and CommonJS builds load and export the same constants as the source", async () => {
    const esm = (await import(pathToFileURL(join(root, "dist/esm/config/config.js")).href)) as Record<string, unknown>;
    const cjs = createRequire(import.meta.url)(join(root, "dist/cjs/config/config.js")) as Record<string, unknown>;
    const exports = {
      ApiVersion,
      LPGEndpoint,
      Operation,
      PRODUCTION_ENDPOINTS,
      Resource,
      SDK_VERSION,
      SDK_VERSION_HEADER_VALUE,
    };
    for (const m of [esm, cjs]) expect({ ...m }).toEqual(exports);
    expect(JSON.parse(readFileSync(join(root, "dist/cjs/package.json"), "utf8"))).toEqual({ type: "commonjs" });
  });
});

describe("test environment (vitest.config.ts)", () => {
  it("runs on the Node version package.json's engines requires, so a test run on an older Node fails", () => {
    const { engines } = JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")) as {
      engines: { node: string };
    };
    const floor = /^>=(\d+)\.(\d+)\.(\d+)$/.exec(engines.node)!.slice(1).map(Number);
    const have = process.versions.node.split(".").map(Number);
    const cmp = have[0] - floor[0] || have[1] - floor[1] || have[2] - floor[2];
    expect(cmp >= 0, `${process.versions.node} vs ${engines.node}`).toBe(true);
  });

  it("has no AWS_*, proxy or Node TLS trust variables from the machine, and no AWS shared config or credentials file", () => {
    // Already scrubbed: both AWS files point at the missing path, and scrubbing again changes nothing.
    expect(process.env.AWS_CONFIG_FILE).toBe(join(import.meta.dirname, "setup/no-aws-config"));
    expect(process.env.AWS_SHARED_CREDENTIALS_FILE).toBe(process.env.AWS_CONFIG_FILE);
    expect(scrubbedEnv(process.env, process.env.AWS_CONFIG_FILE!)).toEqual({ ...process.env });
    for (const f of [process.env.AWS_CONFIG_FILE!, process.env.AWS_SHARED_CREDENTIALS_FILE!])
      expect(existsSync(f), f).toBe(false);
  });

  it("scrubbedEnv drops exactly the AWS_*, proxy and Node TLS trust variables, whatever their case, and sets the AWS files", () => {
    const env = {
      AWS_REGION: "x",
      AWS_PROFILE: "x",
      HTTPS_PROXY: "x",
      http_proxy: "x",
      No_Proxy: "x",
      ALL_PROXY: "x",
      NODE_TLS_REJECT_UNAUTHORIZED: "0",
      NODE_EXTRA_CA_CERTS: "x",
      AWS_CONFIG_FILE: "/home/me/.aws/config",
      PATH: "/bin",
      AWSX: "x",
      NODE_OPTIONS: "x",
    };
    const before = { ...env };
    expect(scrubbedEnv(env, "/nonexistent")).toEqual({
      PATH: "/bin",
      AWSX: "x",
      NODE_OPTIONS: "x",
      AWS_CONFIG_FILE: "/nonexistent",
      AWS_SHARED_CREDENTIALS_FILE: "/nonexistent",
    });
    expect(env).toEqual(before); // a copy: the input is left alone
  });
});
