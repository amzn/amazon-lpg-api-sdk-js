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
 * The client's core (src/client/client.ts): create/initialize and every configuration check, the URL each call
 * builds (endpoint, API version, resource ID check, the test routes (`/test/...`)), the test-only loopback base URL hook
 * (also end to end over real HTTP on 127.0.0.1), the extra-argument check, and formatTimestamp. Requests go to the
 * fake gateway (test/setup/fake-gateway.ts).
 */
import { describe, expect, it } from "vitest";
import { LendingPartnerGatewayClient, formatTimestamp, type ClientConfig } from "../src/client/client.js";
import { TEST_BASE_URL } from "../src/client/base-url-override.js";
import { baseUrlOverride as publishedBaseUrlOverride } from "../src/client/base-url-override.published.js";
import { LPGEncryptionError, LPGInvalidRequestError, LPGKeyError, Messages } from "../src/errors/errors.js";
import { DEFAULT_TIMEOUT_MS, type Transport } from "../src/http/transport.js";
import { StringSecurityKeyProvider, type SecurityKeyProvider } from "../src/keys/keys.js";
import { rsaPair } from "./setup/keys.js";
import { anyArg, notNull, rejection } from "./setup/assert.js";
import { API_KEY, FakeGateway } from "./setup/fake-gateway.js";
import { serve } from "./setup/loopback.js";

const OFFER = '{"offerId":"o1"}';
const typeError = (message: string) => new TypeError(message);
/** The configuration of `g` with `edit` applied to a copy (to break one part). */
function edited(g: FakeGateway, edit: (c: Record<string, Record<string, unknown>>) => void): ClientConfig {
  const c = g.config() as unknown as Record<string, Record<string, unknown>>;
  const copy = { security: { ...c.security }, aws: { ...c.aws }, lpg: { ...c.lpg } };
  edit(copy);
  return copy as unknown as ClientConfig;
}
const createFails = (c: ClientConfig) => rejection(LendingPartnerGatewayClient.create(c));

describe("create and initialize", () => {
  it("send nothing (STS and LPG are first called by a request); the first call goes to the endpoint and API version", async () => {
    const g = new FakeGateway().on("GET", "/v1.1/offers/o1", { json: OFFER });
    const c = await g.client();
    expect(g.seen).toEqual([]);
    expect(await c.getOffer("o1")).toMatchObject({ offerId: "o1" });
    expect(g.seen.map((s) => `${s.method} ${s.path} ${s.headers.host}`)).toEqual([
      "GET /v1.1/offers/o1 lending-na-beta.amazonservices.com",
    ]);
    expect(g.seen[0].headers.authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=ASIATEST\/\d{8}\/us-west-2\/execute-api\/aws4_request, /,
    );
    expect(g.seen[0].headers["x-api-key"]).toBe(API_KEY);
  });

  it("apiVersion V1 uses /v1; the region follows the endpoint", async () => {
    const g = new FakeGateway().on("GET", "/v1/offers/o1", { json: OFFER });
    await (await g.client({ endpoint: "EU_TEST", apiVersion: "V1" })).getOffer("o1");
    expect([g.seen[0].path, g.seen[0].headers.host, /\/eu-west-1\//.test(g.seen[0].headers.authorization)]).toEqual([
      "/v1/offers/o1",
      "lending-eu-gamma.amazonservices.com",
      true,
    ]);
  });

  it("a client used before initialize: a TypeError", async () => {
    await expect(new LendingPartnerGatewayClient().getOffer("o1")).rejects.toThrow(
      typeError("LendingPartnerGatewayClient is not initialized; call initialize() first"),
    );
  });

  it("timeoutMs: the default (20 s) or the configured value reaches the transport", async () => {
    const g = new FakeGateway().on("GET", "/v1.1/offers/o1", { json: OFFER });
    const timeouts: number[] = [];
    const transport: Transport = async (r, o) => (timeouts.push(o.timeoutMs), g.transport(r, o));
    await (await g.client({ transport })).getOffer("o1");
    await (await g.client({ transport, timeoutMs: 1 })).getOffer("o1");
    await (await g.client({ transport, timeoutMs: 2 ** 31 - 1 })).getOffer("o1");
    expect(timeouts).toEqual([DEFAULT_TIMEOUT_MS, 1, 2 ** 31 - 1]);
  });
});

describe("configuration checks (TypeError unless a key cannot be loaded)", () => {
  const g = new FakeGateway();

  it("null config parts: Java's non-null message for Java's three configs", async () => {
    expect(await rejection(LendingPartnerGatewayClient.create(anyArg(null)))).toEqual(notNull("securityConfig"));
    expect(await createFails(edited(g, (c) => void delete (c as { aws?: unknown }).aws))).toEqual(notNull("awsConfig"));
    expect(await createFails(edited(g, (c) => void ((c as { lpg?: unknown }).lpg = null)))).toEqual(
      notNull("lpgConfig"),
    );
  });

  it("an unknown option name in security, aws or lpg (a misspelt one would be ignored), listing the options", async () => {
    expect(await createFails(edited(g, (c) => void (c.security.defaultSigningKeyID = "k")))).toEqual(
      typeError(
        "security.defaultSigningKeyID is not an option (amazonSigningPublicKeyProvider, amazonEncryptionPublicKeyProvider, signingPrivateKeyProvider, encryptionPrivateKeyProvider, amazonStandbySigningPublicKeyProvider, standbyEncryptionPrivateKeyProvider, verificationPublicKeyProvider, defaultAmazonEncryptionKeyId, defaultSigningKeyId, defaultEncryptionKeyId, verificationPublicKeyId)",
      ),
    );
    expect(await createFails(edited(g, (c) => void (c.aws.rolearn = "x")))).toEqual(
      typeError(
        "aws.rolearn is not an option (apiKey, credentials, awsAccessKey, awsSecretKey, roleArn, sessionName, stsClientConfig)",
      ),
    );
    expect(await createFails(edited(g, (c) => void (c.lpg.timeout = 5)))).toEqual(
      typeError("lpg.timeout is not an option (endpoint, apiVersion, transport, timeoutMs)"),
    );
    expect(await createFails(edited(g, (c) => void (c.lpg["bad\nname"] = 5)))).toMatchObject({
      message: expect.stringMatching(/^lpg\.bad\\u000aname is not an option/),
    });
  });

  it("key providers: the four required ones must be providers; the optional ones may be null or undefined, else providers", async () => {
    for (const k of [
      "amazonSigningPublicKeyProvider",
      "amazonEncryptionPublicKeyProvider",
      "signingPrivateKeyProvider",
      "encryptionPrivateKeyProvider",
    ]) {
      expect(await createFails(edited(g, (c) => void (c.security[k] = undefined)))).toEqual(
        typeError(`security.${k} is required (a SecurityKeyProvider)`),
      );
      expect(await createFails(edited(g, (c) => void (c.security[k] = { getKeyById: "no" })))).toEqual(
        typeError(`security.${k} is required (a SecurityKeyProvider)`),
      );
    }
    for (const k of [
      "amazonStandbySigningPublicKeyProvider",
      "standbyEncryptionPrivateKeyProvider",
      "verificationPublicKeyProvider",
    ]) {
      await LendingPartnerGatewayClient.create(edited(g, (c) => void (c.security[k] = null)));
      expect(await createFails(edited(g, (c) => void (c.security[k] = "pem text")))).toEqual(
        typeError(`security.${k} must be a SecurityKeyProvider`),
      );
    }
  });

  it("a key that is not found or cannot be loaded: LPGKeyError naming what the key is for", async () => {
    const none: SecurityKeyProvider = { getKeyById: async () => undefined };
    const cases: [string, string][] = [
      ["amazonEncryptionPublicKeyProvider", "Amazon encryption key"],
      ["signingPrivateKeyProvider", "signing key"],
      ["encryptionPrivateKeyProvider", "encryption key"],
      ["verificationPublicKeyProvider", "verification key"],
    ];
    for (const [k, role] of cases) {
      const e = await createFails(edited(g, (c) => void (c.security[k] = none)));
      expect(e).toBeInstanceOf(LPGKeyError);
      expect(e.message).toContain(role);
    }
    const wrongKid = await createFails(edited(g, (c) => void (c.security.defaultSigningKeyId = "no-such-kid")));
    expect([wrongKid.constructor, (wrongKid as LPGKeyError).kid]).toEqual([LPGKeyError, "no-such-kid"]);
    const io = new Error("EACCES: permission denied");
    expect(
      await createFails(
        edited(g, (c) => void (c.security.signingPrivateKeyProvider = { getKeyById: () => Promise.reject(io) })),
      ),
    ).toBe(io);
  });

  it("endpoint and apiVersion: one of the names (own names only)", async () => {
    const endpoints = "lpg.endpoint must be one of NA_PROD, EU_PROD, AP_PROD, NA_TEST, EU_TEST, AP_TEST, NA_BETA";
    for (const e of [undefined, "na_beta", "toString", 3])
      expect(await createFails(edited(g, (c) => void (c.lpg.endpoint = e)))).toEqual(typeError(endpoints));
    for (const v of ["V2", "hasOwnProperty", 1])
      expect(await createFails(edited(g, (c) => void (c.lpg.apiVersion = v)))).toEqual(
        typeError("lpg.apiVersion must be one of V1, V1_1"),
      );
  });

  it("apiKey: required, and a visible-ASCII header value (the message never echoes it)", async () => {
    for (const k of [undefined, "", 42])
      expect(await createFails(edited(g, (c) => void (c.aws.apiKey = k)))).toEqual(typeError("aws.apiKey is required"));
    for (const k of ["two words", "line\nbreak", "naïve"]) {
      expect(await createFails(edited(g, (c) => void (c.aws.apiKey = k)))).toEqual(
        typeError("aws.apiKey contains characters that cannot be sent in a header (visible ASCII only)"),
      );
    }
  });

  it("timeoutMs: an integer from 1 to 2147483647", async () => {
    for (const t of [0, -5, 1.5, 2 ** 31, Number.NaN, Number.POSITIVE_INFINITY, "100"]) {
      expect(await createFails(edited(g, (c) => void (c.lpg.timeoutMs = t)))).toEqual(
        typeError("lpg.timeoutMs must be an integer from 1 to 2147483647"),
      );
    }
  });

  it("baseUrl is refused (choose an endpoint); a transport must be a function; the credentials options are checked", async () => {
    expect(await createFails(edited(g, (c) => void (c.lpg.baseUrl = "https://elsewhere.example")))).toEqual(
      typeError("lpg.baseUrl is not supported: choose lpg.endpoint"),
    );
    expect(await createFails(edited(g, (c) => void (c.lpg.transport = "fetch")))).toEqual(
      typeError("lpg.transport must be a function"),
    );
    expect(await createFails(edited(g, (c) => void (c.aws.credentials = undefined)))).toEqual(
      typeError("aws: set credentials, or awsAccessKey, awsSecretKey and roleArn"),
    );
  });

  it("checks the options before any key is loaded: a bad aws block is reported even when a key is missing too", async () => {
    const loads: string[] = [];
    const none: SecurityKeyProvider = { getKeyById: async (kid) => void loads.push(String(kid)) };
    const e = await createFails(
      edited(g, (c) => ((c.security.signingPrivateKeyProvider = none), (c.aws.credentials = undefined))),
    );
    expect([e.message, loads]).toEqual(["aws: set credentials, or awsAccessKey, awsSecretKey and roleArn", []]);
  });

  it("the top level, and each part, must be an object of known options; Java members its client never reads get their own message", async () => {
    expect(await createFails(Object.assign(g.config(), { endpoint: "NA_TEST" }) as ClientConfig)).toEqual(
      typeError("config.endpoint is not an option (security, aws, lpg)"),
    );
    expect(await createFails(edited(g, (c) => void ((c as Record<string, unknown>).security = "x")))).toEqual(
      typeError("security must be an object"),
    );
    expect(await createFails(edited(g, (c) => void ((c as Record<string, unknown>).lpg = "NA_TEST")))).toEqual(
      typeError("lpg must be an object"),
    );
    expect(await createFails(edited(g, (c) => void (c.security.defaultAmazonSigningKeyId = "k")))).toEqual(
      typeError(
        "security.defaultAmazonSigningKeyId is not used: the Java SDK's client does not read it either; remove it",
      ),
    );
    expect(await createFails(edited(g, (c) => void (c.lpg.endpont = "NA_TEST")))).toMatchObject({
      message: expect.stringMatching(/^lpg\.endpont is not an option/),
    });
  });

  it("keys load in Java's order: with the verification key and the encryption key both missing, the verification key is reported", async () => {
    const none: SecurityKeyProvider = { getKeyById: async () => undefined };
    const e = await createFails(
      edited(
        g,
        (c) => (
          (c.security.verificationPublicKeyProvider = none),
          (c.security.encryptionPrivateKeyProvider = { getKeyById: async () => undefined })
        ),
      ),
    );
    expect(e.message).toContain("verification key");
  });
});

describe("key rotation", () => {
  it("a response signed with Amazon's standby signing key and encrypted to the partner's standby key opens", async () => {
    const primary = new FakeGateway();
    const standby = { ...primary.parties, amazonSigning: rsaPair(), partnerEncryption: rsaPair() };
    const kids = { sign: "amazon-signing-standby", encrypt: "partner-encryption-standby" };
    const gateway = new FakeGateway(standby).on("GET", "/v1.1/offers/o1", { json: OFFER, kids });
    const base = primary.config({ transport: gateway.transport });
    const security = {
      ...base.security,
      amazonStandbySigningPublicKeyProvider: new StringSecurityKeyProvider(standby.amazonSigning.publicPem, kids.sign),
      standbyEncryptionPrivateKeyProvider: new StringSecurityKeyProvider(
        standby.partnerEncryption.privatePem,
        kids.encrypt,
      ),
    };
    const c = await LendingPartnerGatewayClient.create({ ...base, security });
    expect(await c.getOffer("o1")).toMatchObject({ offerId: "o1" });
    const withoutStandby = await LendingPartnerGatewayClient.create(base);
    expect(await rejection(withoutStandby.getOffer("o1"))).toBeInstanceOf(LPGEncryptionError); // no key for the standby kid
  });
});

describe("URLs: resource IDs and the test routes (`/test/...`)", () => {
  it("a resource ID must be 1-128 of [A-Za-z0-9._-], starting with a letter or digit: else LPGInvalidRequestError, before sending", async () => {
    const g = new FakeGateway();
    const c = await g.client();
    const ids: unknown[] = ["", "../x", "a/b", "a?b", ".hidden", "x".repeat(129), "ü"];
    // Dot segments and their encoded form, a line break at the end (the pattern has no `m` flag), a blank, non-strings.
    ids.push(".", "..", "%2e%2e", "a\n", "a b", 5, {});
    for (const id of ids) {
      const e = await rejection(c.getOffer(id as string));
      expect([e.constructor, e.message], JSON.stringify(id)).toEqual([
        LPGInvalidRequestError,
        Messages.INVALID_RESOURCE_ID,
      ]);
    }
    expect(g.seen).toEqual([]);
    g.on("GET", `/v1.1/offers/${"A".repeat(128)}`, { json: OFFER }).on("GET", "/v1.1/offers/a._-9", { json: OFFER });
    await c.getOffer("A".repeat(128));
    await c.getOffer("a._-9");
    expect(g.seen).toHaveLength(2);
  });

  it("a test route on a production endpoint: LPGInvalidRequestError, before sending", async () => {
    for (const endpoint of ["NA_PROD", "EU_PROD", "AP_PROD"] as const) {
      const g = new FakeGateway();
      const e = await rejection((await g.client({ endpoint })).inquireOffer("o1"));
      expect([e.constructor, e.message, g.seen.length]).toEqual([LPGInvalidRequestError, Messages.PROD_TEST_ROUTE, 0]);
    }
  });
});

describe("the test-only loopback base URL hook", () => {
  const withBase = (g: FakeGateway, base: unknown, lpg: Record<string, unknown> = {}): ClientConfig => {
    const c = g.config(lpg as never);
    return { ...c, lpg: Object.assign({ ...c.lpg }, { [TEST_BASE_URL]: base }) };
  };

  it("end to end over HTTP on 127.0.0.1: the base URL and its path replace the endpoint's URL (trailing slashes dropped)", async () => {
    const g = new FakeGateway().on("GET", "/gw/v1.1/offers/o1", { json: OFFER });
    const base = await serve(g.listener);
    const c = await LendingPartnerGatewayClient.create(withBase(g, `${base}/gw//`, { transport: undefined }));
    expect(await c.getOffer("o1")).toMatchObject({ offerId: "o1" });
    expect(g.seen.map((s) => `${s.method} ${s.path} ${s.headers.host}`)).toEqual([
      `GET /gw/v1.1/offers/o1 ${base.slice(7)}`,
    ]);
  });

  it("only http(s) on 127.0.0.1, [::1] or localhost, with an optional port and a plain path", async () => {
    const g = new FakeGateway();
    for (const ok of ["http://127.0.0.1:9", "https://localhost", "http://[::1]:8080/a/b", "http://localhost/"]) {
      await LendingPartnerGatewayClient.create(withBase(g, ok));
    }
    const refused = typeError(
      "the test base URL must be http(s)://127.0.0.1, [::1] or localhost, with an optional port and plain path",
    );
    for (const bad of [
      42,
      "not a url",
      "ftp://127.0.0.1",
      "https://lending.example",
      "http://u:p@127.0.0.1",
      "http://127.0.0.1/a?b",
      "http://127.0.0.1/a#b",
      "http://127.0.0.1/a/../b",
    ]) {
      expect(await createFails(withBase(g, bad))).toEqual(refused);
    }
  });

  it("the endpoint still decides whether the test routes (`/test/...`) are allowed", async () => {
    const g = new FakeGateway();
    const e = await rejection(
      (
        await LendingPartnerGatewayClient.create(withBase(g, "http://127.0.0.1:9", { endpoint: "NA_PROD" }))
      ).inquireOffer("o1"),
    );
    expect(e.message).toBe(Messages.PROD_TEST_ROUTE);
  });

  it("the published build's version ignores the key (scripts/build.mjs ships it; packaging.test.ts checks dist)", () => {
    const lpg = { endpoint: "NA_BETA", [TEST_BASE_URL]: "http://127.0.0.1:9" };
    expect(publishedBaseUrlOverride(lpg)).toBeUndefined();
    expect(publishedBaseUrlOverride({ [TEST_BASE_URL]: 42 })).toBeUndefined();
  });
});

describe("extra arguments (javac would refuse the call)", () => {
  it("a method or create called with more arguments than it takes: a TypeError, nothing sent", async () => {
    const g = new FakeGateway();
    const c = await g.client();
    await expect((c.getOffer as (...a: unknown[]) => Promise<unknown>)("o1", "extra")).rejects.toThrow(
      typeError("getOffer: takes at most 1 argument, not 2 (Java would not compile it)"),
    );
    await expect((c.createOffer as (...a: unknown[]) => Promise<unknown>)({}, "m", "k", "x")).rejects.toThrow(
      typeError("createOffer: takes at most 3 arguments, not 4 (Java would not compile it)"),
    );
    await expect(
      (LendingPartnerGatewayClient.create as (...a: unknown[]) => Promise<unknown>)(g.config(), {}),
    ).rejects.toThrow(typeError("create: takes at most 1 argument, not 2 (Java would not compile it)"));
    expect(g.seen).toEqual([]);
  });

  it("the guarded methods keep their names (stack traces, logs)", () => {
    expect([LendingPartnerGatewayClient.prototype.getOffer.name, LendingPartnerGatewayClient.create.name]).toEqual([
      "getOffer",
      "create",
    ]);
  });
});

describe("formatTimestamp", () => {
  it("formats a Date as the SDK sends it: UTC with milliseconds", () => {
    expect(formatTimestamp(new Date("2026-01-02T03:04:05+01:00"))).toBe("2026-01-02T02:04:05.000Z");
  });
});
