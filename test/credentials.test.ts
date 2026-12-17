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
 * AWS credentials (src/aws/credentials.ts): the configuration rules, the cache (Java DefaultRoleManager: refresh when
 * 60 s or less remain, one refresh at a time), the STS client configuration (global endpoint, timeouts, agents), STS
 * through an in-process request handler (nothing leaves the process), the 15 s deadline, the reset retry, the proxy,
 * and how a failure becomes an LPGCredentialsError (transient rule, redaction, the cause kept).
 */
import { Agent as HttpAgent, type IncomingMessage } from "node:http";
import { Agent as HttpsAgent } from "node:https";
import { Readable } from "node:stream";
import { inspect } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type AwsConfig,
  cached,
  credentialsFor,
  proxyEnvSupported,
  redactAwsIds,
  STS_DEADLINE_MS,
  stsClientConfig,
  stsTransient,
} from "../src/aws/credentials.js";
import type { AwsCredentials } from "../src/aws/signer.js";
import { LPGCredentialsError } from "../src/errors/errors.js";
import { failure as rejection } from "./setup/failure.js";
import { refusingProxy, serve } from "./setup/loopback.js";

const ROLE = "arn:aws:iam::123456789012:role/LPGApiInvoke";
const LONG_TERM = {
  apiKey: "partner-api-key",
  awsAccessKey: "AKIDLONGTERM",
  awsSecretKey: "long-term-secret",
  roleArn: ROLE,
};
const creds = (expiresInMs?: number): AwsCredentials => ({
  accessKeyId: "ASIATEMP",
  secretAccessKey: "temp-secret",
  sessionToken: "temp-token",
  ...(expiresInMs === undefined ? {} : { expiration: new Date(Date.now() + expiresInMs) }),
});
const failure = (p: Promise<unknown>) => rejection<LPGCredentialsError>(p);
const EMPTY_KEY = "Credentials provider returned an empty access key ID or secret access key";
const NOT_A_TOKEN = "Credentials provider returned a session token that is not a string";
const NOT_FRESH = "Credentials provider returned credentials that expire in 60 s or less (or have expired)";
const reset = () => Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
/** Runs `body` with `process.versions.node` set to `version` (restored afterwards). */
function onNode<T>(version: string, body: () => T): T {
  const real = process.versions.node;
  Object.defineProperty(process.versions, "node", { value: version });
  try {
    return body();
  } finally {
    Object.defineProperty(process.versions, "node", { value: real });
  }
}
/** Waits (on real time: vi.waitFor would advance fake timers) until `ok()`. */
async function until(ok: () => boolean): Promise<void> {
  while (!ok()) await new Promise((r) => setImmediate(r));
}
/** Sets HTTPS_PROXY for one test; the other proxy variables are cleared (vitest restores all of them). */
function proxyEnv(url: string): void {
  vi.stubEnv("HTTPS_PROXY", url);
  for (const k of ["https_proxy", "NO_PROXY", "no_proxy"]) vi.stubEnv(k, undefined);
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const assumed = `<AssumeRoleResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><AssumeRoleResult><Credentials>
  <AccessKeyId>ASIASTS</AccessKeyId><SecretAccessKey>sts-secret</SecretAccessKey><SessionToken>sts-token</SessionToken>
  <Expiration>2099-01-01T00:00:00Z</Expiration></Credentials></AssumeRoleResult></AssumeRoleResponse>`;
const stsError = (code: string, message: string) =>
  `<ErrorResponse><Error><Type>Sender</Type><Code>${code}</Code><Message>${message}</Message></Error><RequestId>req-1</RequestId></ErrorResponse>`;
type Answer = { status: number; body: string } | Error | Promise<never>;
interface StsCall {
  hostname: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}
/** An in-process STS (a smithy request handler): records each call and gives the n-th answer (from 0). */
function fakeSts(answer: (n: number) => Answer) {
  const calls: StsCall[] = [];
  const requestHandler = {
    metadata: { handlerProtocol: "http/1.1" },
    updateHttpClientConfig() {},
    httpHandlerConfigs: () => ({}),
    async handle(req: StsCall) {
      const a = answer(
        calls.push({
          hostname: req.hostname,
          method: req.method,
          headers: { ...req.headers },
          body: String(req.body),
        }) - 1,
      );
      if (a instanceof Error || a instanceof Promise) throw await a;
      const headers = { "content-type": "text/xml", "x-amzn-requestid": "req-1" };
      return { response: { statusCode: a.status, headers, body: Readable.from([Buffer.from(a.body)]) } };
    },
  };
  return { calls, requestHandler };
}
const viaSts = (sts: ReturnType<typeof fakeSts>, over: Partial<AwsConfig> = {}) =>
  credentialsFor({ ...LONG_TERM, stsClientConfig: { requestHandler: sts.requestHandler }, ...over })();

describe("configuration", () => {
  it.each<[string, Partial<AwsConfig>, string]>([
    ["an empty roleArn", { ...LONG_TERM, roleArn: "" }, "aws.roleArn must be a non-empty string"],
    ["a non-string roleArn", { credentials: creds(), roleArn: 1 as never }, "aws.roleArn must be a non-empty string"],
    [
      "credentials and keys",
      { ...LONG_TERM, credentials: creds() },
      "aws: set either credentials or awsAccessKey and awsSecretKey, not both",
    ],
    [
      "keys without a role",
      { awsAccessKey: "a", awsSecretKey: "s" },
      "aws: set credentials, or awsAccessKey, awsSecretKey and roleArn",
    ],
    [
      "a key missing",
      { awsAccessKey: "a", roleArn: ROLE },
      "aws: set credentials, or awsAccessKey, awsSecretKey and roleArn",
    ],
    ["nothing", {}, "aws: set credentials, or awsAccessKey, awsSecretKey and roleArn"],
    [
      "null credentials",
      { credentials: null as never },
      "aws.credentials must be credentials or a function returning them",
    ],
    [
      "string credentials",
      { credentials: "AKID" as never },
      "aws.credentials must be credentials or a function returning them",
    ],
    ["a non-string session name", { ...LONG_TERM, sessionName: 1 as never }, "aws.sessionName must be a string"],
  ])("refuses %s", (_, c, message) => {
    expect(() => credentialsFor({ apiKey: "k", ...c })).toThrow(new TypeError(message));
  });

  it("signs with the caller's credentials or provider when there is no role", async () => {
    const own = creds();
    expect(await credentialsFor({ apiKey: "k", credentials: own })()).toBe(own);
    const provider = vi.fn(async () => own);
    const p = credentialsFor({ apiKey: "k", credentials: provider });
    expect([await p(), await p()]).toEqual([own, own]);
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it("refuses HTTPS_PROXY on a Node without https.Agent proxyEnv (unless the caller brings a handler or an agent)", () => {
    expect([
      proxyEnvSupported("24.5.0"),
      proxyEnvSupported("25.0.0"),
      proxyEnvSupported("24.4.1"),
      proxyEnvSupported("22.20.0"),
    ]).toEqual([true, true, false, false]);
    proxyEnv("http://127.0.0.1:1");
    const agent = new HttpsAgent();
    onNode("24.4.0", () => {
      expect(() => credentialsFor(LONG_TERM)).toThrow(
        new TypeError(
          "aws: HTTPS_PROXY (or https_proxy) is set, but Node 24.4.0 cannot send STS through a proxy (https.Agent proxyEnv needs Node >= 24.5.0). Upgrade Node, or pass aws.stsClientConfig.requestHandler.httpsAgent (a proxy agent, or `new https.Agent()` to go direct) or a request handler.",
        ),
      );
      expect(() =>
        credentialsFor({ ...LONG_TERM, stsClientConfig: { requestHandler: { httpsAgent: undefined } } }),
      ).toThrow(TypeError);
      expect(() =>
        credentialsFor({ ...LONG_TERM, stsClientConfig: { requestHandler: fakeSts(() => reset()).requestHandler } }),
      ).not.toThrow();
      expect(() =>
        credentialsFor({ ...LONG_TERM, stsClientConfig: { requestHandler: { httpsAgent: agent } } }),
      ).not.toThrow();
      vi.stubEnv("HTTPS_PROXY", undefined);
      vi.stubEnv("https_proxy", "http://127.0.0.1:1");
      expect(() => credentialsFor(LONG_TERM)).toThrow(TypeError);
      vi.stubEnv("https_proxy", undefined);
      expect(() => credentialsFor(LONG_TERM)).not.toThrow();
    });
    agent.destroy();
  });

  it.each<[string, string, string]>([
    ["no scheme", "127.0.0.1:3128", "does not start with http:// or https://"],
    ["user info without a scheme", "user:S3cretPw@127.0.0.1:3128", "does not start with http:// or https://"],
    [
      "an upper-case scheme",
      "HTTP://127.0.0.1:3128",
      "has an upper-case scheme (Node reads only a lower-case http:// or https://)",
    ],
    [
      "a SOCKS proxy",
      "socks5://127.0.0.1:1080",
      "has another scheme (such as socks5://), and Node supports only http:// and https:// proxies",
    ],
    [
      "a scheme that may be a secret",
      "S3cretPw://127.0.0.1:3128",
      "has another scheme (such as socks5://), and Node supports only http:// and https:// proxies",
    ],
    ["an unparsable URL", "http://user:S3cretPw@127.0.0.1:99999", "is not a valid URL"],
    ["a line break", "http://127.0.0.1:3128\r\nX-S3cretPw: 1", "is not a valid URL"],
  ])(
    "refuses an HTTPS_PROXY with %s, which STS would not go through (Node ignores it or throws with the value)",
    (_, value, problem) => {
      proxyEnv(value);
      const message = `aws: HTTPS_PROXY ${problem}: STS would not use it as a proxy. Fix it, or pass aws.stsClientConfig.requestHandler.httpsAgent (a proxy agent, or \`new https.Agent()\` to go direct) or a request handler.`;
      onNode("24.5.0", () => expect(() => credentialsFor(LONG_TERM)).toThrow(new TypeError(message)));
      const agent = new HttpsAgent();
      expect(() =>
        credentialsFor({ ...LONG_TERM, stsClientConfig: { requestHandler: { httpsAgent: agent } } }),
      ).not.toThrow();
      expect(() =>
        credentialsFor({ ...LONG_TERM, stsClientConfig: { requestHandler: fakeSts(() => reset()).requestHandler } }),
      ).not.toThrow();
      agent.destroy();
    },
  );

  it("checks the proxy variable Node reads: https_proxy before HTTPS_PROXY; accepts http:// and https:// proxies", () => {
    for (const ok of ["http://user:pw@127.0.0.1:3128", "https://127.0.0.1:3128", "http://[::1]:3128/"]) {
      proxyEnv(ok);
      expect(() => credentialsFor(LONG_TERM), ok).not.toThrow();
    }
    proxyEnv("not a proxy");
    vi.stubEnv("https_proxy", "http://127.0.0.1:3128");
    expect(() => credentialsFor(LONG_TERM)).not.toThrow();
    proxyEnv("http://127.0.0.1:3128");
    vi.stubEnv("https_proxy", "socks://127.0.0.1:1080");
    expect(() => credentialsFor(LONG_TERM)).toThrow(/^aws: https_proxy has another scheme /);
  });
});

describe("cache (Java DefaultRoleManager)", () => {
  it("keeps credentials while more than 60 s remain, then refreshes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const source = vi.fn(async () => creds(61_000));
    const p = cached(source);
    await p();
    vi.advanceTimersByTime(999);
    await p();
    expect(source).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    await p();
    expect(source).toHaveBeenCalledTimes(2);
  });

  it("keeps credentials without an expiration; shares one refresh; retries after a failure", async () => {
    let n = 0;
    const p = cached(async () => (n++ === 0 ? Promise.reject(reset()) : creds()));
    expect(await failure(p())).toBeInstanceOf(LPGCredentialsError);
    const [a, b] = await Promise.all([p(), p()]);
    expect([a, n]).toEqual([b, 2]);
    await p();
    expect(n).toBe(2);
  });

  it("does not fall back to still-valid credentials when a refresh fails (as Java)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let n = 0;
    const p = cached(async () => (n++ === 0 ? creds(61_000) : Promise.reject(reset())));
    await p();
    vi.advanceTimersByTime(1_000);
    expect(await failure(p())).toBeInstanceOf(LPGCredentialsError);
  });

  it.each<[string, unknown, string]>([
    ["nothing", undefined, "Credentials provider returned no credentials"],
    ["no secret", { accessKeyId: "a" }, "Credentials provider returned no credentials"],
    ["an empty access key ID", { ...creds(), accessKeyId: "" }, EMPTY_KEY],
    ["an empty secret access key", { ...creds(), secretAccessKey: "" }, EMPTY_KEY],
    ["a numeric session token", { ...creds(), sessionToken: 5 }, NOT_A_TOKEN],
    ["a String object session token", { ...creds(), sessionToken: new String("t") }, NOT_A_TOKEN],
    ["expired credentials", creds(-1), NOT_FRESH],
    ["credentials 60 s from expiring", creds(60_000), NOT_FRESH],
    [
      "a string expiration",
      { ...creds(), expiration: "2099-01-01" },
      "Credentials provider returned an expiration that is not a valid Date",
    ],
    [
      "an invalid Date",
      { ...creds(), expiration: new Date(NaN) },
      "Credentials provider returned an expiration that is not a valid Date",
    ],
  ])("refuses a provider result with %s", async (_, value, message) => {
    const e = await failure(cached(async () => value as AwsCredentials)());
    expect([e.constructor, e.message, e.transient]).toEqual([LPGCredentialsError, message, false]);
  });

  it("caches no refused result: each call asks the provider again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const source = vi.fn(async () => creds(60_000));
    const p = cached(source);
    for (let i = 0; i < 2; i++) expect((await failure(p())).message).toBe(NOT_FRESH);
    expect(source).toHaveBeenCalledTimes(2);
  });

  it("accepts an absent session token (undefined or null)", async () => {
    for (const sessionToken of [undefined, null]) {
      const c = { ...creds(), sessionToken } as unknown as AwsCredentials;
      expect(await cached(async () => c)()).toBe(c);
    }
  });

  it("maps a provider that throws synchronously", async () => {
    const throwing = () => {
      throw new Error("no profile");
    };
    const e = await failure(cached(throwing)());
    expect(e.message).toBe("Could not get AWS credentials: Error: no profile");
  });
});

describe("STS client configuration", () => {
  it("defaults: the global endpoint as Java, one attempt, FIPS/dual-stack off, 5 s / 10 s timeouts, proxy-aware agents", () => {
    const c = stsClientConfig(undefined);
    expect(c).toMatchObject({
      region: "us-east-1",
      endpoint: "https://sts.amazonaws.com",
      maxAttempts: 1,
      useFipsEndpoint: false,
      useDualstackEndpoint: false,
      ignoreConfiguredEndpointUrls: true,
    });
    const h = c.requestHandler as Record<string, unknown>;
    expect(h).toMatchObject({
      connectionTimeout: 5000,
      requestTimeout: 10000,
      socketTimeout: 10000,
      throwOnRequestTimeout: true,
    });
    expect(h.httpsAgent).toBeInstanceOf(HttpsAgent);
    expect(h.httpAgent).toBeInstanceOf(HttpAgent);
  });

  it("a regional endpoint is opt-in; an undefined member is unset; handler options merge, a handler instance is kept", () => {
    for (const k of ["region", "endpoint", "useGlobalEndpoint"])
      expect(stsClientConfig({ [k]: "x" }).endpoint, k).toBe(k === "endpoint" ? "x" : undefined);
    expect(stsClientConfig({ region: undefined, maxAttempts: undefined })).toMatchObject({
      endpoint: "https://sts.amazonaws.com",
      maxAttempts: 1,
    });
    // FIPS and dual-stack have no global endpoint: turning one on hands the endpoint to the AWS SDK.
    for (const k of ["useFipsEndpoint", "useDualstackEndpoint"]) {
      expect([stsClientConfig({ [k]: true }).endpoint, stsClientConfig({ [k]: false }).endpoint], k).toEqual([
        undefined,
        "https://sts.amazonaws.com",
      ]);
    }
    expect(stsClientConfig({ region: "eu-west-1", maxAttempts: 3, useFipsEndpoint: true })).toMatchObject({
      region: "eu-west-1",
      maxAttempts: 3,
      useFipsEndpoint: true,
    });
    const merged = stsClientConfig({ requestHandler: { requestTimeout: 1, httpsAgent: undefined } }).requestHandler;
    expect(merged).toMatchObject({ requestTimeout: 1, connectionTimeout: 5000, httpsAgent: expect.any(HttpsAgent) });
    const instance = fakeSts(() => reset()).requestHandler;
    expect(stsClientConfig({ requestHandler: instance }).requestHandler).toBe(instance);
  });

  it("ignores an endpoint URL from the environment (AWS_ENDPOINT_URL_STS) unless the caller opts back in", async () => {
    vi.stubEnv("AWS_ENDPOINT_URL_STS", "https://sts.elsewhere.example");
    vi.stubEnv("AWS_ENDPOINT_URL", "https://all.elsewhere.example");
    const hostFor = async (over: Record<string, unknown>) => {
      const sts = fakeSts(() => ({ status: 200, body: assumed }));
      await viaSts(sts, { stsClientConfig: { requestHandler: sts.requestHandler, ...over } });
      return sts.calls[0]!.hostname;
    };
    expect(await hostFor({ region: "eu-west-1" })).toBe("sts.eu-west-1.amazonaws.com");
    expect(await hostFor({})).toBe("sts.amazonaws.com");
    expect(await hostFor({ region: "eu-west-1", ignoreConfiguredEndpointUrls: false })).toBe("sts.elsewhere.example");
  });
});

describe("AssumeRole", () => {
  it("calls the global endpoint, signed with the long-term keys, with the default session name", async () => {
    const sts = fakeSts(() => ({ status: 200, body: assumed }));
    const config: AwsConfig = {
      ...LONG_TERM,
      sessionName: null as never,
      stsClientConfig: { requestHandler: sts.requestHandler },
    };
    const provider = credentialsFor(config);
    config.roleArn = "arn:aws:iam::123456789012:role/Changed"; // read when the provider is built
    expect(await provider()).toMatchObject({
      accessKeyId: "ASIASTS",
      secretAccessKey: "sts-secret",
      sessionToken: "sts-token",
      expiration: new Date("2099-01-01T00:00:00Z"),
    });
    expect(sts.calls).toHaveLength(1);
    const [call] = sts.calls;
    expect([call!.hostname, call!.method]).toEqual(["sts.amazonaws.com", "POST"]);
    expect(Object.fromEntries(new URLSearchParams(call!.body))).toMatchObject({
      Action: "AssumeRole",
      RoleArn: ROLE,
      RoleSessionName: "lpg-sdk-js",
    });
    expect(call!.headers.authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIDLONGTERM\/\d{8}\/us-east-1\/sts\/aws4_request,/,
    );
  });

  it("sends an empty session name as it is (Java SDK 1.0.0 sends an empty RoleSessionName too, DefaultRoleManager.generateRequestUrl; STS refuses it)", async () => {
    const sts = fakeSts(() => ({ status: 200, body: assumed }));
    await viaSts(sts, { sessionName: "" });
    const form = new URLSearchParams(sts.calls[0]!.body);
    expect([form.has("RoleSessionName"), form.get("RoleSessionName")]).toEqual([true, ""]);
  });

  it("assumes the role from the caller's credentials, with the caller's session name", async () => {
    const sts = fakeSts(() => ({ status: 200, body: assumed }));
    await viaSts(sts, {
      awsAccessKey: undefined,
      awsSecretKey: undefined,
      credentials: async () => creds(),
      sessionName: "ops",
    });
    expect(new URLSearchParams(sts.calls[0]!.body).get("RoleSessionName")).toBe("ops");
    expect(sts.calls[0]!.headers).toMatchObject({
      "x-amz-security-token": "temp-token",
      authorization: expect.stringContaining("Credential=ASIATEMP/"),
    });
  });

  it("retries a connection reset before any response once (a stale pooled connection)", async () => {
    const once = fakeSts((n) => (n === 0 ? reset() : { status: 200, body: assumed }));
    expect((await viaSts(once)).accessKeyId).toBe("ASIASTS");
    const twice = fakeSts(() => reset());
    const e = await failure(viaSts(twice));
    expect([e.transient, e.status, e.errorCode, twice.calls.length]).toEqual([true, undefined, undefined, 2]);
    // A reset during the TLS handshake (a new connection, never sent) is not retried.
    const handshake = fakeSts(() =>
      Object.assign(new Error("Client network socket disconnected before secure TLS connection was established"), {
        code: "ECONNRESET",
      }),
    );
    await failure(viaSts(handshake));
    expect(handshake.calls).toHaveLength(1);
    // A reset once STS has answered (a status) is not retried.
    const answered = fakeSts(() => Object.assign(reset(), { $metadata: { httpStatusCode: 200 } }));
    await failure(viaSts(answered));
    expect(answered.calls).toHaveLength(1);
    const refused = fakeSts(() =>
      Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:443"), { code: "ECONNREFUSED", syscall: "connect" }),
    );
    await failure(viaSts(refused));
    expect(refused.calls).toHaveLength(1);
  });

  it(`fails after ${STS_DEADLINE_MS} ms as a transient error, and does not retry the abandoned call`, async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let fail: (e: Error) => void = () => undefined;
    const sts = fakeSts(() => new Promise<never>((_, ko) => (fail = ko)));
    let settled = false;
    const p = failure(viaSts(sts)).finally(() => (settled = true));
    await until(() => sts.calls.length === 1);
    await vi.advanceTimersByTimeAsync(STS_DEADLINE_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const e = await p;
    expect([e.message, e.transient]).toEqual([
      `Could not get AWS credentials: TimeoutError: STS did not complete within ${STS_DEADLINE_MS} ms`,
      true,
    ]);
    fail(reset());
    await vi.advanceTimersByTimeAsync(0);
    expect(sts.calls).toHaveLength(1);
  });

  it("bounds the reset retry by the same deadline", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const sts = fakeSts((n) =>
      n === 0
        ? new Promise<never>((_, ko) => setTimeout(() => ko(reset()), 10_000))
        : new Promise<never>(() => undefined),
    );
    let settled = false;
    const p = failure(viaSts(sts)).finally(() => (settled = true));
    await until(() => sts.calls.length === 1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sts.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(STS_DEADLINE_MS - 10_001);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await p).message).toContain(`STS did not complete within ${STS_DEADLINE_MS} ms`);
  });

  it("at the deadline, destroys the sockets of its own agents, not of an agent the caller passed", async () => {
    let arrived: (r: IncomingMessage) => void = () => undefined;
    const reached = () => new Promise<IncomingMessage>((ok) => (arrived = ok));
    const endpoint = await serve((req) => arrived(req));
    const slow = { connectionTimeout: 60_000, requestTimeout: 60_000, socketTimeout: 60_000 };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    for (const sdkAgent of [true, false]) {
      const agent = new HttpAgent({ keepAlive: true });
      const destroy = vi.spyOn(agent, "destroy");
      const got = reached();
      const p = failure(
        credentialsFor({
          ...LONG_TERM,
          stsClientConfig: { endpoint, requestHandler: sdkAgent ? slow : { ...slow, httpAgent: agent } },
        })(),
      );
      const req = await got;
      const closed = new Promise((ok) => req.socket.once("close", ok));
      await vi.advanceTimersByTimeAsync(STS_DEADLINE_MS);
      expect((await p).transient).toBe(true);
      if (sdkAgent) await closed;
      else expect([destroy.mock.calls.length, req.socket.destroyed]).toEqual([0, false]);
      agent.destroy();
    }
  });

  it("goes through HTTPS_PROXY to the global endpoint; a proxy refusal is not transient", async () => {
    const proxy = await refusingProxy(403);
    proxyEnv(proxy.url);
    // Pinned to a Node that has https.Agent proxyEnv, whatever runs the tests.
    const e = await failure(onNode("24.5.0", () => credentialsFor(LONG_TERM))());
    expect([e.transient, e.status, proxy.connects.map((c) => c.target)]).toEqual([
      false,
      undefined,
      ["sts.amazonaws.com:443"],
    ]);
  });
});

describe("STS failures as LPGCredentialsError", () => {
  it("keeps the status, code and request id; redacts ARNs and account IDs; keeps a sanitised cause only", async () => {
    const message = `User: ${ROLE} is not authorized (account 123456789012,\t123456789012)`;
    // Long-term keys, then the caller's credentials (with a session token) as the base.
    for (const over of [{}, { awsAccessKey: undefined, awsSecretKey: undefined, credentials: async () => creds() }]) {
      const e = await failure(
        viaSts(
          fakeSts(() => ({ status: 403, body: stsError("AccessDenied", message) })),
          over,
        ),
      );
      expect([e.status, e.errorCode, e.requestId, e.transient]).toEqual([403, "AccessDenied", "req-1", false]);
      expect(e.message).toBe(
        "Could not get AWS credentials (STS 403): AccessDenied: User: arn:[REDACTED] is not authorized (account [ACCOUNT],\\u0009[ACCOUNT]) (request id req-1)",
      );
      const cause = e.cause as Record<string, unknown>;
      expect(Object.keys(cause).sort()).toEqual(["$fault", "$metadata", "name"]);
      expect(cause.$metadata).toEqual({ httpStatusCode: 403, requestId: "req-1", attempts: 1 });
      const all = inspect(e, { depth: Infinity, showHidden: true });
      for (const secret of [
        "long-term-secret",
        "temp-secret",
        "temp-token",
        "Signature=",
        "123456789012",
        "LPGApiInvoke",
      ])
        expect(all).not.toContain(secret);
    }
  });

  it.each<[string, number, string, boolean]>([
    ["500", 500, "InternalFailure", true],
    ["503", 503, "ServiceUnavailable", true],
    ["429", 429, "TooManyRequests", true],
    ["400 Throttling", 400, "Throttling", true],
    ["400 validation", 400, "ValidationError", false],
  ])("STS %s: transient %s", async (_, status, code, transient) => {
    const e = await failure(viaSts(fakeSts(() => ({ status, body: stsError(code, "m") }))));
    expect([e.status, e.errorCode, e.transient]).toEqual([status, code, transient]);
  });

  it("transient: throttling names, a timeout or a reset over a 200, known network failures; nothing unknown", () => {
    const rows: [unknown, boolean][] = [
      [{ name: "ThrottlingException", $metadata: { httpStatusCode: 400 } }, true],
      [{ Code: "SlowDown" }, true],
      [{ name: "TimeoutError", message: "socket timed out", $metadata: { httpStatusCode: 200 } }, true],
      [{ name: "Error", $metadata: { httpStatusCode: 200 } }, false],
      [{ code: "ECONNRESET", $metadata: { httpStatusCode: 200 } }, true],
      [{ code: "ECONNRESET", $metadata: { httpStatusCode: 403 } }, false],
      [{ name: "TimeoutError", message: "socket timed out", $metadata: { httpStatusCode: 403 } }, true],
      [reset(), true],
      [new Error("unknown"), false],
      [null, false],
    ];
    for (const [e, want] of rows) expect(stsTransient(e), inspect(e)).toBe(want);
  });

  it("redacts ARNs of every partition and 12-digit account IDs only", () => {
    expect(
      redactAwsIds(
        "arn:aws:sts::123456789012:assumed-role/R/s, arn:aws-cn:iam::1:role/X; 123456789012 1234567890123 12345678901",
      ),
    ).toBe("arn:[REDACTED], arn:[REDACTED]; [ACCOUNT] 1234567890123 12345678901");
  });

  it("escapes control characters, drops non-string members, redacts and escapes the stack and hints at an ESM bundle", async () => {
    const text = 'Dynamic require of "https" is not supported\nx-api-key: k1';
    const odd = Object.assign(new Error(text), {
      name: "Error\u0007",
      code: "ERR_X\u0001",
      $metadata: { requestId: 7, attempts: { n: 1 } },
    });
    const e = await failure(cached(async () => Promise.reject(odd))());
    const escaped = 'Error\\u0007: Dynamic require of "https" is not supported\\u000ax-api-key: [REDACTED]';
    expect(e.message).toBe(
      `Could not get AWS credentials: ${escaped} (a bundler put the AWS SDK's CommonJS code into an ESM bundle: keep @aws-sdk/credential-providers external)`,
    );
    const cause = e.cause as Error & { $metadata: unknown; code: unknown };
    expect([e.requestId, cause.$metadata, cause.name, cause.code]).toEqual([
      undefined,
      { requestId: 7 },
      "Error\\u0007",
      "ERR_X\\u0001",
    ]);
    expect(cause.stack!.split("\n")[0]).toBe(escaped);
    expect(cause.stack).not.toContain("k1");
    const status = Object.assign(new Error("m"), {
      name: "Bad\u0007",
      $fault: "client\u0007",
      $metadata: { httpStatusCode: 400, requestId: "r\u0007" },
    });
    const s = await failure(cached(async () => Promise.reject(status))());
    expect([s.errorCode, s.requestId]).toEqual(["Bad\\u0007", "r\\u0007"]);
    expect(s.cause).toMatchObject({ $fault: "client\\u0007", $metadata: { requestId: "r\\u0007" } });
    const read = await failure(
      cached(async () => Promise.reject(Object.assign(new Error("m"), { $metadata: { httpStatusCode: 200 } })))(),
    );
    expect([read.status, read.errorCode]).toEqual([200, undefined]);
    const tunnel = await failure(
      cached(async () => Promise.reject(new Error("Failed to establish tunnel to http://user:p@ss@proxy:3128")))(),
    );
    expect(tunnel.message).toBe(
      "Could not get AWS credentials: Error: Failed to establish tunnel to http://[REDACTED]@proxy:3128",
    );
    const frameless = await failure(
      cached(async () => Promise.reject({ message: "m", stack: "no frames 123456789012" }))(),
    );
    expect((frameless.cause as Error).stack).toBe("Error: m");
    const framed = await failure(
      cached(async () =>
        Promise.reject({ message: "m", stack: "Error: m\n    at f (Signature=abc123, 123456789012)" }),
      )(),
    );
    expect((framed.cause as Error).stack).toBe("Error: m\n    at f (Signature=[REDACTED], [ACCOUNT])");
    const proxied = await failure(
      cached(async () => Promise.reject({ message: "m", stack: "Error: m\n    at f (http://u:pw@proxy:3128)" }))(),
    );
    expect((proxied.cause as Error).stack).toBe("Error: m\n    at f (http://[REDACTED]@proxy:3128)");
    const controls = await failure(
      cached(async () => Promise.reject({ message: "m", stack: "Error: m\n    at f (a\u0007\u001b[31m)\n    at g" }))(),
    );
    expect((controls.cause as Error).stack).toBe("Error: m\n    at f (a\\u0007\\u001b[31m)\n    at g");
    const bare = await failure(cached(async () => Promise.reject(Object.create(null)))());
    expect([bare.message, (bare.cause as Error).message, (bare.cause as Error).name]).toEqual([
      "Could not get AWS credentials",
      "[unprintable value]",
      "Error",
    ]);
    for (const [value, text] of [
      ["text", "text"],
      [undefined, "undefined"],
    ]) {
      const plain = await failure(cached(async () => Promise.reject(value))());
      expect([plain.message, (plain.cause as Error).message]).toEqual(["Could not get AWS credentials", text]);
    }
  });

  it("redacts Authorization and Proxy-Authorization values to the end of the line (a proxy echoing the CONNECT)", async () => {
    const echo =
      "Failed to establish tunnel to sts.amazonaws.com:443 via http://127.0.0.1:1/: HTTP/1.1 403 Forbidden CONNECT sts.amazonaws.com:443 HTTP/1.1";
    const rows: [string, string][] = [
      [
        `${echo} | proxy-authorization: Basic dXNlcjpTM2NyZXRQcm94eVB3 | proxy-connection: keep-alive`,
        `${echo} | proxy-authorization: [REDACTED]`,
      ],
      [
        `${echo}\r\nProxy-Authorization: Basic dXNlcjpTM2NyZXRQcm94eVB3\r\nHost: sts`,
        `${echo}\\u000d\\u000aProxy-Authorization: [REDACTED]\\u000aHost: sts`,
      ],
      ['{\\"Authorization\\":\\"Bearer S3cretToken\\"}\\nnext line', '{\\"Authorization\\":[REDACTED]\\nnext line'],
      ['\\\\"proxy\\u002dauthorization\\\\":\\\\"Basic S3cret\\\\"', '\\\\"proxy\\u002dauthorization\\\\":[REDACTED]'],
      ["Proxy-Authorization:\r\n Basic S3cret\r\nHost: sts", "Proxy-Authorization:[REDACTED]\\u000aHost: sts"],
      ["Proxy-Authorization:\\r\\n\tBasic S3cret\\r\\nHost: sts", "Proxy-Authorization:[REDACTED]\\nHost: sts"],
      [JSON.stringify("Proxy-Authorization: Basic x\r\n\tS3cret"), '"Proxy-Authorization: [REDACTED]'],
      ["Proxy-Authorization: Basic x\rS3cret", "Proxy-Authorization: [REDACTED]"],
      ["authorization=Basic S3cret, more", "authorization=[REDACTED]"],
      ["User: x is not authorized to perform: sts:AssumeRole", "User: x is not authorized to perform: sts:AssumeRole"],
    ];
    for (const [text, want] of rows) {
      const e = await failure(cached(async () => Promise.reject(new Error(text)))());
      expect(e.message, text).toBe(`Could not get AWS credentials: Error: ${want}`);
      expect((e.cause as Error).stack!.split("\n")[0], text).toBe(`Error: ${want}`);
    }
    // The frames are redacted as one text: a value folded onto the next line is caught (the next frame, indented,
    // counts as a folded line too: more is hidden, nothing leaks).
    const framed = await failure(
      cached(async () =>
        Promise.reject({ message: "m", stack: "Error: m\n    at f (Proxy-Authorization: Basic S3cret)\n    at g" }),
      )(),
    );
    expect((framed.cause as Error).stack).toBe("Error: m\n    at f (Proxy-Authorization: [REDACTED]");
    const folded = await failure(
      cached(async () =>
        Promise.reject(new Error("proxy said:\n    at CONNECT\nProxy-Authorization: Basic x\r\n S3cret")),
      )(),
    );
    expect(inspect(folded, { depth: Infinity, showHidden: true })).not.toContain("S3cret");
    // A value of megabytes can exhaust the regex engine's stack: the text is withheld, the error is still mapped. The
    // name is escaped twice, which redactCredentials does not cover, so this regex still meets the whole value.
    const huge = await failure(
      cached(async () => Promise.reject(new Error(String.raw`\\"authorization\\":\\"` + "a".repeat(32 << 20))))(),
    );
    expect([huge.constructor, huge.message]).toEqual([
      LPGCredentialsError,
      "Could not get AWS credentials: Error: [text withheld: too large to redact]",
    ]);
  });

  it("redacts user info without // too (an HTTPS_PROXY value without a scheme), not an e-mail address or a path", async () => {
    const e = await failure(
      cached(async () =>
        Promise.reject(new Error("proxy user:S3cretPw@proxy.example:3128 refused; ask ops@example.com")),
      )(),
    );
    expect(e.message).toBe(
      "Could not get AWS credentials: Error: proxy [REDACTED]@proxy.example:3128 refused; ask ops@example.com",
    );
    expect(inspect(e, { depth: Infinity, showHidden: true })).not.toContain("S3cretPw");
    const frame = "Error: m\n    at f (C:\\app\\node_modules\\@aws-sdk\\client-sts\\index.js:1:2)";
    expect((await failure(cached(async () => Promise.reject({ message: "m", stack: frame }))())).cause).toMatchObject({
      stack: frame,
    });
  });

  it("redacts account IDs in the name, code, $fault and request ids too; keeps a UUID request id whole", async () => {
    const metadata = { httpStatusCode: 403, requestId: "123456789012", extendedRequestId: "ext-123456789012" };
    const odd = Object.assign(new Error("m"), {
      name: "AccessDenied_123456789012",
      code: "X123456789012",
      $fault: "client 123456789012",
      $metadata: metadata,
    });
    const e = await failure(cached(async () => Promise.reject(odd))());
    expect([e.message, e.errorCode, e.requestId]).toEqual([
      "Could not get AWS credentials (STS 403): AccessDenied_[ACCOUNT]: m (request id [ACCOUNT])",
      "AccessDenied_[ACCOUNT]",
      "[ACCOUNT]",
    ]);
    expect(e.cause).toMatchObject({
      name: "AccessDenied_[ACCOUNT]",
      code: "X[ACCOUNT]",
      $fault: "client [ACCOUNT]",
      $metadata: { requestId: "[ACCOUNT]", extendedRequestId: "ext-[ACCOUNT]" },
    });
    expect(inspect(e, { depth: Infinity, showHidden: true })).not.toContain("123456789012");
    const nested = await failure(
      cached(async () => Promise.reject(Object.assign(new Error("m"), { cause: { code: "E123456789012" } })))(),
    );
    expect(nested.cause).toMatchObject({ code: "E[ACCOUNT]" });
    const uuid = "c0ffee00-1234-4321-abcd-123456789012";
    const kept = await failure(
      cached(async () =>
        Promise.reject(
          Object.assign(new Error("m"), {
            $metadata: { httpStatusCode: 403, requestId: uuid, extendedRequestId: uuid },
          }),
        ),
      )(),
    );
    expect([kept.requestId, (kept.cause as { $metadata: unknown }).$metadata]).toEqual([
      uuid,
      { httpStatusCode: 403, requestId: uuid, extendedRequestId: uuid },
    ]);
  });

  it("passes an LPGCredentialsError through unchanged", async () => {
    const own = new LPGCredentialsError("mine", 401);
    expect(await failure(cached(async () => Promise.reject(own))())).toBe(own);
  });
});
