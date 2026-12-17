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
 * The client's request pipeline (src/http/request-handler.ts): which headers are sent and which are signed, the
 * request envelope, the credential checks, how a transport failure, a missing response and a non-2xx status become
 * errors (and that the message never repeats the failure's own text), and how the response envelope is opened.
 * The Amazon side is test/setup/amazon-side.ts (jose directly).
 */
import { inspect } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signRequest } from "../src/aws/signer.js";
import { SDK_VERSION, SDK_VERSION_HEADER_VALUE } from "../src/config/config.js";
import {
  LPGEncryptionError,
  LPGInvalidResponseError,
  LPGNotFoundError,
  LPGServiceUnavailableError,
  LPGTransportError,
} from "../src/errors/errors.js";
import {
  ClientRequestHandler,
  CONTENT_TYPE,
  USER_AGENT,
  amzDate,
  transportMessage,
  type ClientRequestHandlerOptions,
} from "../src/http/request-handler.js";
import type { NetFailure } from "../src/http/net-errors.js";
import { fetchTransport, type TransportRequest, type TransportResponse } from "../src/http/transport.js";
import type { AwsCredentials } from "../src/aws/signer.js";
import { JsonNumber } from "../src/wire/json.js";
import { openRequest, partnerKeys, parties, sealResponse } from "./setup/amazon-side.js";
import { anyArg, rejection } from "./setup/assert.js";
import { serve } from "./setup/loopback.js";

const P = parties();
const URL_ = "https://lending-na-beta.amazonservices.com/v1.1/offers/offer-1";
const CREDS: AwsCredentials = { accessKeyId: "ASIATEST", secretAccessKey: "secret", sessionToken: "token" };
const ok = (body: string, headers: Record<string, string> = {}): TransportResponse => ({
  status: 200,
  statusText: "OK",
  headers,
  body,
});

/** A handler whose transport records each request and answers with `answer`. */
function handler(
  answer: (r: TransportRequest) => TransportResponse | Promise<TransportResponse>,
  o: Partial<ClientRequestHandlerOptions> = {},
) {
  const sent: { request: TransportRequest; timeoutMs: number }[] = [];
  const h = new ClientRequestHandler({
    apiKey: "partner-api-key",
    region: "us-east-1",
    credentials: async () => CREDS,
    ...partnerKeys(P),
    transport: async (request, { timeoutMs }) => (sent.push({ request, timeoutMs }), answer(request)),
    timeoutMs: 1234,
    ...o,
  });
  return { h, sent };
}
const identity = (j: unknown) => j;
afterEach(() => vi.useRealTimers());

describe("amzDate", () => {
  it("is yyyyMMdd'T'HHmmss'Z' in UTC, milliseconds dropped", () => {
    expect(amzDate(new Date("2026-09-04T10:15:30.999Z"))).toBe("20260904T101530Z");
    expect(amzDate(new Date("2026-01-02T03:04:05+05:00"))).toBe("20260101T220405Z");
  });
});

describe("ClientRequestHandler: the request", () => {
  it("GET: host, x-amz-date, x-api-key and the session token signed; the SDK version and user agent sent unsigned; no body", async () => {
    vi.useFakeTimers({ now: new Date("2026-09-04T10:15:30Z"), toFake: ["Date"] });
    const { h, sent } = handler(async () => ok(await sealResponse('{"offerId":"offer-1"}', P)));
    await h.call("GET", URL_, undefined, identity);
    const [{ request, timeoutMs }] = sent;
    expect(timeoutMs).toBe(1234);
    expect([request.method, request.url, "body" in request]).toEqual(["GET", URL_, false]);
    const expected = await signRequest({
      method: "GET",
      url: URL_,
      headers: {
        host: "lending-na-beta.amazonservices.com",
        "x-amz-date": "20260904T101530Z",
        "x-api-key": "partner-api-key",
      },
      credentials: CREDS,
      region: "us-east-1",
      service: "execute-api",
      signingDate: new Date("2026-09-04T10:15:30Z"),
    });
    expect(request.headers).toEqual({
      ...expected,
      "x-amz-lpg-sdk-ver": SDK_VERSION_HEADER_VALUE,
      "user-agent": USER_AGENT,
    });
    expect(request.headers.authorization).toContain("SignedHeaders=host;x-amz-date;x-amz-security-token;x-api-key,");
    expect(request.headers["user-agent"]).toBe(`amazon-lpg-api-sdk-js/${SDK_VERSION} node/${process.version}`);
  });

  it("POST/PUT with a payload: the body is the request envelope (PS256 JWS in a JWE) of the JSON text; content-type unsigned", async () => {
    const { h, sent } = handler(async () => ok(await sealResponse("{}", P)));
    await h.call("PUT", URL_, { offerId: "offer-1", amount: new JsonNumber("1E+3") }, identity);
    const { request } = sent[0];
    expect(request.headers["content-type"]).toBe(CONTENT_TYPE);
    expect(request.headers.authorization).not.toContain("content-type");
    const opened = await openRequest(request.body!, P);
    expect(opened.jweHeader).toMatchObject({ alg: "RSA-OAEP-256", enc: "A256GCM", kid: "amazon-encryption" });
    expect(opened.jwsHeader).toMatchObject({ alg: "PS256", kid: "partner-signing" });
    expect(opened.claims.payload).toBe('{"offerId":"offer-1","amount":1E+3}');
  });

  it("POST without a payload sends an empty body (still with the content type); GET never sends one", async () => {
    const { h, sent } = handler(async () => ok(await sealResponse("{}", P)));
    await h.call("POST", URL_, undefined, identity);
    await h.call("GET", URL_, { ignored: true }, identity);
    expect([sent[0].request.body, sent[0].request.headers["content-type"]]).toEqual(["", CONTENT_TYPE]);
    expect([sent[1].request.body, sent[1].request.headers["content-type"]]).toEqual([undefined, undefined]);
  });

  it("credentials without a session token: none sent or signed; one that cannot be a header value is refused before sending", async () => {
    const { h, sent } = handler(async () => ok(await sealResponse("{}", P)), {
      credentials: async () => ({ accessKeyId: "AKIDLONG", secretAccessKey: "s", sessionToken: "" }),
    });
    await h.call("GET", URL_, undefined, identity);
    expect(sent[0].request.headers["x-amz-security-token"]).toBeUndefined();
    const bad = (c: AwsCredentials) => handler(() => ok(""), { credentials: async () => c }).h;
    await expect(
      bad({ accessKeyId: "AKID", secretAccessKey: "s", sessionToken: "tok en" }).call("GET", URL_, undefined, identity),
    ).rejects.toThrow(
      new TypeError("The AWS session token contains characters that cannot be sent in a header (visible ASCII only)"),
    );
    for (const accessKeyId of ["AKID\n", anyArg(undefined), anyArg(123)]) {
      await expect(bad({ accessKeyId, secretAccessKey: "s" }).call("GET", URL_, undefined, identity)).rejects.toThrow(
        new TypeError("The AWS access key ID contains characters that cannot be sent in a header (visible ASCII only)"),
      );
    }
    const numeric = handler(() => ok(""), {
      credentials: async () => ({ accessKeyId: "AKID", secretAccessKey: "s", sessionToken: anyArg(123) }),
    });
    await expect(numeric.h.call("GET", URL_, undefined, identity)).rejects.toThrow(
      new TypeError("The AWS session token contains characters that cannot be sent in a header (visible ASCII only)"),
    );
    expect(numeric.sent).toEqual([]);
    const nullToken = handler(async () => ok(await sealResponse("{}", P)), {
      credentials: async () => ({ accessKeyId: "AKID", secretAccessKey: "s", sessionToken: anyArg(null) }),
    });
    await nullToken.h.call("GET", URL_, undefined, identity);
    expect(nullToken.sent[0].request.headers["x-amz-security-token"]).toBeUndefined(); // null is no token, as ""
  });

  it("keeps its keys, API key and credentials out of util.inspect", () => {
    expect(inspect(handler(() => ok("")).h)).not.toMatch(/partner-api-key|signingKey|credentials/);
  });

  it("a credentials failure is thrown as is, before anything is sent", async () => {
    const boom = new Error("no credentials");
    const { h, sent } = handler(() => ok(""), { credentials: () => Promise.reject(boom) });
    expect(await rejection(h.call("GET", URL_, undefined, identity))).toBe(boom);
    expect(sent).toEqual([]);
  });
});

describe("ClientRequestHandler: failures", () => {
  it("a transport failure is an LPGTransportError: classified code, transient, may-have-been-processed, the cause kept", async () => {
    const refused = Object.assign(new Error("connect ECONNREFUSED 10.0.0.1:443"), {
      code: "ECONNREFUSED",
      syscall: "connect",
    });
    const e = await rejection(handler(() => Promise.reject(refused)).h.call("GET", URL_, undefined, identity));
    expect(e).toBeInstanceOf(LPGTransportError);
    expect(e).toMatchObject({
      message: "Request failed (lending-na-beta.amazonservices.com:443): ECONNREFUSED",
      code: "ECONNREFUSED",
      transient: true,
      requestMayHaveBeenProcessed: false,
      cause: refused,
    });
  });

  it("an LPGError from the transport passes through unchanged", async () => {
    const own = new LPGTransportError("the transport's own");
    expect(await rejection(handler(() => Promise.reject(own)).h.call("GET", URL_, undefined, identity))).toBe(own);
  });

  it("a transport that returns no response: LPGTransportError", async () => {
    for (const r of [undefined, null, "text"]) {
      const e = await rejection(handler(() => r as never).h.call("GET", URL_, undefined, identity));
      expect([e.constructor, e.message]).toEqual([LPGTransportError, "Transport returned no response"]);
    }
  });

  it("a status from the transport that is not an integer from 100 to 999: LPGInvalidResponseError, without response info", async () => {
    for (const status of [
      "200",
      200.5,
      undefined,
      null,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      0,
      99,
      1000,
      -200,
      2 ** 53,
    ]) {
      const e = await rejection(
        handler(() => ({ ...ok(""), status }) as never).h.call("GET", URL_, undefined, identity),
      );
      expect([e.constructor, e.message, (e as LPGInvalidResponseError).status], String(status)).toEqual([
        LPGInvalidResponseError,
        "Invalid response: the transport's status is not an HTTP status",
        undefined,
      ]);
      expect(e.cause).toBeInstanceOf(TypeError);
    }
    // The bounds are HTTP statuses, mapped by status as any other non-2xx.
    for (const status of [100, 999]) {
      const e = await rejection(handler(() => ({ ...ok(""), status })).h.call("GET", URL_, undefined, identity));
      expect([e.constructor === LPGInvalidResponseError, (e as LPGInvalidResponseError).status]).toEqual([
        false,
        status,
      ]);
    }
  });

  it("a non-2xx status is the status's error class, with the response; 2xx other than 200 is read", async () => {
    const e = await rejection(
      handler(() => ({
        status: 404,
        statusText: "Not Found",
        headers: { "x-amzn-requestid": "req-1" },
        body: '{"message":"no offer"}',
      })).h.call("GET", URL_, undefined, identity),
    );
    expect(e).toBeInstanceOf(LPGNotFoundError);
    expect(e).toMatchObject({ status: 404, requestId: "req-1", body: '{"message":"no offer"}' });
    expect(
      await rejection(
        handler(() => ({ status: 503, statusText: "", headers: {}, body: "" })).h.call(
          "GET",
          URL_,
          undefined,
          identity,
        ),
      ),
    ).toBeInstanceOf(LPGServiceUnavailableError);
    expect(
      await rejection(
        handler(() => ({ status: 199, statusText: "", headers: {}, body: "" })).h.call(
          "GET",
          URL_,
          undefined,
          identity,
        ),
      ),
    ).toMatchObject({ status: 199, message: "199" });
    expect(
      await rejection(
        handler(() => ({ status: 300, statusText: "", headers: {}, body: "" })).h.call(
          "GET",
          URL_,
          undefined,
          identity,
        ),
      ),
    ).toMatchObject({ status: 300, message: "300" });
    const { h } = handler(async () => ({
      status: 299,
      statusText: "",
      headers: {},
      body: await sealResponse('{"a":1}', P),
    }));
    expect(await h.call("GET", URL_, undefined, (j) => j)).toEqual({ a: new JsonNumber("1") });
  });
});

describe("ClientRequestHandler: what the transport returned, read once", () => {
  const call = (res: unknown) => rejection(handler(() => res as never).h.call("GET", URL_, undefined, identity));

  it("a body that is not a string (numeric, object, none), on a 2xx or not: LPGInvalidResponseError, without response info", async () => {
    for (const status of [200, 503])
      for (const body of [5, { message: "x" }, undefined, null, Symbol("s")]) {
        const e = await call({ ...ok(""), status, body });
        expect([e.constructor, e.message, (e as LPGInvalidResponseError).status], `${status} ${String(body)}`).toEqual([
          LPGInvalidResponseError,
          "Invalid response: the transport's body is not a string",
          undefined,
        ]);
      }
  });

  it("a throwing getter (status line, headers, body or one header): LPGInvalidResponseError with that error as the cause", async () => {
    const thrown = new Error("hostile");
    const throwing = {
      enumerable: true,
      get: (): never => {
        throw thrown;
      },
    };
    for (const member of ["status", "statusText", "headers", "body"]) {
      const e = await call(Object.defineProperty({ ...ok("") }, member, throwing));
      expect([e.constructor, e.message, e.cause], member).toEqual([
        LPGInvalidResponseError,
        "Invalid response: the transport's response could not be read",
        thrown,
      ]);
    }
    for (const status of [200, 404]) {
      const e = await call({ ...ok(""), status, headers: Object.defineProperty({}, "x-amzn-requestid", throwing) });
      expect([e.constructor, e.message, e.cause], String(status)).toEqual([
        LPGInvalidResponseError,
        "Invalid response: the transport's headers could not be read",
        thrown,
      ]);
    }
  });

  it("reads each member once: the status checked is the status mapped, and the error keeps the values read", async () => {
    /** A response whose members give `first` on the first read and `later` after; `reads` counts the reads. */
    const changing = (first: Record<string, unknown>, later: Record<string, unknown>) => {
      const reads: Record<string, number> = {};
      const res = {};
      for (const member of Object.keys(first)) {
        Object.defineProperty(res, member, {
          enumerable: true,
          get: () => ((reads[member] = (reads[member] ?? 0) + 1) === 1 ? first[member] : later[member]),
        });
      }
      return { res, reads };
    };
    const later = { status: 503, statusText: "Later", headers: {}, body: 5 };
    // A non-2xx: mapped by the status read, with the reason, headers and body read with it.
    const notFound = changing(
      { status: 404, statusText: "Not Found", headers: { "x-amzn-requestid": "req-1" }, body: "no offer" },
      later,
    );
    const e = await call(notFound.res);
    expect(e).toBeInstanceOf(LPGNotFoundError);
    expect(e).toMatchObject({
      status: 404,
      statusText: "Not Found",
      message: "404 Not Found\nno offer",
      requestId: "req-1",
      body: "no offer",
    });
    expect(notFound.reads).toEqual({ status: 1, statusText: 1, headers: 1, body: 1 });
    // A 2xx whose envelope does not open: the error's response info is the response that was opened.
    const ok200 = changing(
      { status: 200, statusText: "OK", headers: { "x-amzn-requestid": "req-2" }, body: "not an envelope" },
      later,
    );
    const opened = await call(ok200.res);
    expect(opened).toBeInstanceOf(LPGEncryptionError);
    expect(opened).toMatchObject({ status: 200, statusText: "OK", requestId: "req-2" });
    expect(ok200.reads).toEqual({ status: 1, statusText: 1, headers: 1, body: 1 });
  });

  it("a reason phrase that is not a string counts as none (the status's own reason in the message)", async () => {
    for (const statusText of [503, undefined, null, { toString: () => "x" }, Symbol("s")]) {
      const e = await call({ status: 503, statusText, headers: {}, body: "" });
      expect([e.constructor, e.message, (e as LPGServiceUnavailableError).statusText], String(statusText)).toEqual([
        LPGServiceUnavailableError,
        "503 Service Unavailable",
        "",
      ]);
    }
  });
});

describe("ClientRequestHandler: the call's deadline (timeoutMs)", () => {
  it("is handed to the transport; with the default transport, a server that never answers is a transient timeout, possibly processed", async () => {
    const base = await serve(() => undefined); // takes the request, never answers
    const { h, sent } = handler(() => ok(""), { timeoutMs: 250 });
    await rejection(h.call("GET", URL_, undefined, identity));
    expect(sent.map((s) => s.timeoutMs)).toEqual([250]);
    const started = Date.now();
    const e = await rejection(
      handler(() => ok(""), { transport: fetchTransport, timeoutMs: 250 }).h.call(
        "POST",
        `${base}/v1.1/applications`,
        {},
        identity,
      ),
    );
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(e).toBeInstanceOf(LPGTransportError);
    expect(e).toMatchObject({
      message: `Request timed out (${new URL(base).host}): ETIMEDOUT_READ`,
      code: "ETIMEDOUT_READ",
      transient: true,
      requestMayHaveBeenProcessed: true,
    });
  });
});

describe("ClientRequestHandler: the response", () => {
  it("the decrypted payload, parsed losslessly, goes through read; its result is returned", async () => {
    const { h } = handler(async () => ok(await sealResponse('{"amount":0.10,"n":12345678901234567890}', P)));
    expect(await h.call("GET", URL_, undefined, async (j) => ({ read: j }))).toEqual({
      read: { amount: new JsonNumber("0.10"), n: new JsonNumber("12345678901234567890") },
    });
  });

  it("an envelope that does not open, a payload that is not JSON and a read that throws all carry the response info", async () => {
    const headers = { "x-amzn-requestid": "req-9" };
    const bad = await rejection(handler(() => ok("not-a-jwe", headers)).h.call("GET", URL_, undefined, identity));
    expect(bad).toBeInstanceOf(LPGEncryptionError);
    expect(bad).toMatchObject({ status: 200, requestId: "req-9" });

    const notJson = await rejection(
      handler(async () => ok(await sealResponse("{oops", P), headers)).h.call("GET", URL_, undefined, identity),
    );
    expect(notJson).toBeInstanceOf(LPGInvalidResponseError);
    expect(notJson).toMatchObject({
      message: "Invalid response: the payload is not JSON",
      status: 200,
      requestId: "req-9",
    });
    expect(notJson.cause).toBeInstanceOf(SyntaxError);

    const mine = new LPGInvalidResponseError("read refused it");
    const fromRead = await rejection(
      handler(async () => ok(await sealResponse("{}", P), headers)).h.call("GET", URL_, undefined, () => {
        throw mine;
      }),
    );
    expect(fromRead).toBe(mine);
    expect(fromRead).toMatchObject({ status: 200, requestId: "req-9" });
  });
});

describe("transportMessage: host and port, then the code or the error's name, never its message", () => {
  const f = (o: Partial<NetFailure> = {}): NetFailure => ({
    code: undefined,
    transient: false,
    timeout: false,
    sent: true,
    ...o,
  });
  const u = new URL("https://user:pw@lending.example/v1.1/offers/x?q=1");

  it("timeouts and proxy refusals", () => {
    expect(transportMessage(new Error("x"), u, f({ timeout: true, code: "ETIMEDOUT_READ" }))).toBe(
      "Request timed out (lending.example:443): ETIMEDOUT_READ",
    );
    expect(transportMessage(new Error("x"), u, f({ timeout: true }))).toBe("Request timed out (lending.example:443)");
    expect(transportMessage(new Error("x"), u, f({ code: "EPROXY", proxyStatus: 407 }))).toBe(
      "Request failed (lending.example:443): the proxy refused the tunnel (HTTP 407)",
    );
  });

  it("the default port by scheme, or the explicit one", () => {
    expect(transportMessage(null, new URL("http://127.0.0.1/x"), f({ code: "ECONNRESET" }))).toBe(
      "Request failed (127.0.0.1:80): ECONNRESET",
    );
    expect(transportMessage(null, new URL("https://localhost:8443/x"), f({ code: "ECONNRESET" }))).toBe(
      "Request failed (localhost:8443): ECONNRESET",
    );
    expect(transportMessage(null, new URL("ftp://h.example/x"), f())).toBe("Request failed (h.example)");
  });

  it("without a code, the error's name: a message with a path, a URL or a header value never appears", () => {
    const where = "lending.example:443";
    expect(transportMessage(new Error("ENOENT: no such file or directory, open '/home/me/.lpg/key.pem'"), u, f())).toBe(
      `Request failed (${where}): Error`,
    );
    expect(
      transportMessage(
        new TypeError("fetch failed", { cause: new Error("connect to https://user:pw@proxy.example") }),
        u,
        f(),
      ),
    ).toBe(`Request failed (${where}): TypeError`);
    expect(transportMessage(new TypeError("Invalid header value: secret"), u, f())).toBe(
      `Request failed (${where}): TypeError`,
    );
    expect(transportMessage(Object.assign(new Error("socket hang up"), { name: "SocketError" }), u, f())).toBe(
      `Request failed (${where}): SocketError`,
    );
  });

  it("a code or name that is not an identifier is left out; a thrown non-object gives neither", () => {
    const where = "lending.example:443";
    expect(transportMessage(Object.assign(new Error("x"), { name: "/etc/passwd" }), u, f({ code: "../x" }))).toBe(
      `Request failed (${where})`,
    );
    expect(transportMessage(Object.assign(new Error("x"), { name: "" }), u, f())).toBe(`Request failed (${where})`);
    expect(transportMessage(Object.assign(new Error("x"), { name: "N".repeat(65) }), u, f())).toBe(
      `Request failed (${where})`,
    );
    expect(transportMessage(Object.assign(new Error("x"), { name: "BadName" }), u, f({ code: "bad code" }))).toBe(
      `Request failed (${where}): BadName`,
    );
    expect(transportMessage("a string", u, f())).toBe(`Request failed (${where})`);
    expect(transportMessage(undefined, u, f({ code: "UND_ERR_SOCKET" }))).toBe(
      `Request failed (${where}): UND_ERR_SOCKET`,
    );
    const hostile = Object.defineProperty(new Error("x"), "name", {
      get: () => {
        throw new Error("no");
      },
    });
    expect(transportMessage(hostile, u, f())).toBe(`Request failed (${where})`);
  });
});
