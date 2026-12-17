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
 * Java's `LPGRequestHandler` (src/http/lpg-request-handler.ts), with the Java message classes and AWSSigV4Signer as a
 * partner would wire them: the model encoded with the client's codec, the headers it sends and which the signer sees,
 * the envelope, the response decoded as the response model, and the argument checks. The Amazon side is
 * test/setup/amazon-side.ts (jose directly).
 */
import { describe, expect, it } from "vitest";
import { AWSSigV4Signer, type AWSSigner, type SignableRequest } from "../src/aws/classes.js";
import { SDK_VERSION_HEADER_VALUE } from "../src/config/config.js";
import { LPGNotFoundError, LPGTransportError } from "../src/errors/errors.js";
import { LPGRequestHandler, type RequestHandler } from "../src/http/lpg-request-handler.js";
import { CONTENT_TYPE, USER_AGENT } from "../src/http/request-handler.js";
import { DEFAULT_TIMEOUT_MS, type Transport, type TransportRequest } from "../src/http/transport.js";
import { Decimal } from "../src/model/decimal.js";
import type { Loan, Offer } from "../src/model/models.js";
import {
  LPGMessageDecrypter,
  LPGMessageEncrypter,
  LPGMessageHandler,
  LPGMessageSignerAndVerifier,
} from "../src/security/message.js";
import { openRequest, partnerKeys, parties, sealResponse } from "./setup/amazon-side.js";
import { anyArg, notNull, rejection } from "./setup/assert.js";
import { serve } from "./setup/loopback.js";

const P = parties();
const K = partnerKeys(P);
const messageHandler = new LPGMessageHandler(
  new LPGMessageEncrypter(K.encryptionKey),
  new LPGMessageDecrypter(K.decryption),
  new LPGMessageSignerAndVerifier(K.verification, K.signingKey),
);
const signer = new AWSSigV4Signer(
  () => "ASIATEST",
  () => "secret",
  () => "token",
  () => "us-east-1",
);
const BASE = "https://lending-na-beta.amazonservices.com/v1.1";

/** A handler whose transport records each request and answers 200 with `payloadJson` sealed. */
function handler(payloadJson = "{}", o: { signer?: AWSSigner; timeoutMs?: number } = {}) {
  const sent: { request: TransportRequest; timeoutMs: number }[] = [];
  const transport: Transport = async (request, { timeoutMs }) => {
    sent.push({ request, timeoutMs });
    return { status: 200, statusText: "OK", headers: {}, body: await sealResponse(payloadJson, P) };
  };
  return {
    h: new LPGRequestHandler(messageHandler, o.signer ?? signer, "partner-api-key", {
      transport,
      ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
    }),
    sent,
  };
}

describe("LPGRequestHandler.makeRequest", () => {
  it("GET: no body; the signer sees host, x-amz-date, x-api-key, the SDK version and user agent, and sets authorization", async () => {
    const seen: SignableRequest[] = [];
    const recording: AWSSigner = {
      generateSignature: async (r, d, service) => (
        seen.push(structuredClone(r)),
        `signed ${d.toISOString()} ${service}`
      ),
    };
    const { h, sent } = handler('{"offerId":"offer-1","offerStatus":"OPEN"}', { signer: recording });
    const offer = (await h.makeRequest(`${BASE}/offers/offer-1`, "GET", undefined, "Offer")) as Offer;
    expect([offer.offerId, offer.offerStatus]).toEqual(["offer-1", "OPEN"]);
    const [{ request, timeoutMs }] = sent;
    expect([request.method, request.url, "body" in request, timeoutMs]).toEqual([
      "GET",
      `${BASE}/offers/offer-1`,
      false,
      DEFAULT_TIMEOUT_MS,
    ]);
    expect(Object.keys(seen[0].headers)).toEqual([
      "host",
      "x-amz-date",
      "x-api-key",
      "x-amz-lpg-sdk-ver",
      "user-agent",
    ]);
    expect(seen[0].headers).toMatchObject({
      host: "lending-na-beta.amazonservices.com",
      "x-api-key": "partner-api-key",
      "x-amz-lpg-sdk-ver": SDK_VERSION_HEADER_VALUE,
      "user-agent": USER_AGENT,
    });
    expect(seen[0].headers["x-amz-date"]).toMatch(/^\d{8}T\d{6}Z$/);
    expect(request.headers.authorization).toMatch(/^signed \d{4}-\d\d-\d\dT[\d:.]+Z execute-api$/);
  });

  it("PUT with a model: encoded as the client encodes it, signed and encrypted; content-type set after signing; the response decoded", async () => {
    const { h, sent } = handler('{"loanId":"l1","version":3,"details":{"amount":1E+3}}');
    const loan: Loan = {
      loanId: "l1",
      details: { amount: Decimal.from("0.0000001"), createdOn: new Date("2026-01-02T03:04:05.006Z") },
    };
    const back = (await h.makeRequest(new URL(`${BASE}/loans/l1`), "PUT", loan, "Loan")) as Loan;
    expect([back.version, back.details?.amount?.toString()]).toEqual([3n, "1000"]);
    const { request } = sent[0];
    expect(request.headers["content-type"]).toBe(CONTENT_TYPE);
    expect(request.headers["x-amz-security-token"]).toBe("token");
    expect(request.headers.authorization).toContain("SignedHeaders=host;x-amz-date;x-amz-security-token;x-api-key,");
    const opened = await openRequest(request.body!, P);
    expect(opened.claims.payload).toBe(
      '{"details":{"amount":1E-7,"createdOn":"2026-01-02T03:04:05.006Z","term":0},"loanId":"l1","version":0}',
    ); // version: a Java long, 0 when unset
  });

  it("the response model may differ from the request model (Java's 7-argument overload)", async () => {
    const { h } = handler('{"isMatch":true}');
    expect(
      await h.makeRequest(
        `${BASE}/applications/a1/verifyBankAccount`,
        "POST",
        { verificationPayload: "p" },
        "VerificationRequestDto",
        "VerificationResultDto",
      ),
    ).toMatchObject({ isMatch: true });
  });

  it("POST with no payload (undefined or null) sends an empty body; a null response payload is an empty model, as Java", async () => {
    const { h, sent } = handler("null");
    expect(
      await h.makeRequest(
        `${BASE}/offers/o/generatePerformanceDataAuthToken`,
        "POST",
        null,
        "PerformanceDataAuthTokenDto",
      ),
    ).toEqual({});
    await h.makeRequest(
      `${BASE}/offers/o/generatePerformanceDataAuthToken`,
      "POST",
      undefined,
      "PerformanceDataAuthTokenDto",
    );
    expect(sent.map((s) => [s.request.body, s.request.headers["content-type"]])).toEqual([
      ["", CONTENT_TYPE],
      ["", CONTENT_TYPE],
    ]);
  });

  it("a non-2xx status is the client's error class; a transport failure is an LPGTransportError", async () => {
    const notFound = new LPGRequestHandler(messageHandler, signer, "k", {
      transport: async () => ({ status: 404, statusText: "Not Found", headers: {}, body: "{}" }),
    });
    const e = await rejection(notFound.makeRequest(`${BASE}/offers/x`, "GET", null, "Offer"));
    expect(e).toBeInstanceOf(LPGNotFoundError);
    const refused = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED", syscall: "connect" });
    const down = new LPGRequestHandler(messageHandler, signer, "k", { transport: () => Promise.reject(refused) });
    const t = await rejection(down.makeRequest(`${BASE}/offers/x`, "GET", null, "Offer"));
    expect(t).toBeInstanceOf(LPGTransportError);
    expect(t).toMatchObject({
      message: "Request failed (lending-na-beta.amazonservices.com:443): ECONNREFUSED",
      code: "ECONNREFUSED",
      requestMayHaveBeenProcessed: false,
    });
  });

  it("checks its arguments before anything is sent: url, method, both model names", async () => {
    const { h, sent } = handler();
    await expect(h.makeRequest(anyArg(null), "GET", null, "Offer")).rejects.toThrow(notNull("url"));
    await expect(h.makeRequest(`${BASE}/x`, anyArg(null), null, "Offer")).rejects.toThrow(notNull("httpMethod"));
    await expect(h.makeRequest(`${BASE}/x`, "GET", null, anyArg(undefined))).rejects.toThrow(
      notNull("clientRequestType"),
    );
    await expect(h.makeRequest(`${BASE}/x`, "GET", null, "Offer", anyArg(null))).rejects.toThrow(
      notNull("clientResponseType"),
    );
    await expect(h.makeRequest(`${BASE}/x`, "PUT", { loanId: 1 }, "Loan")).rejects.toThrow(/^Loan\.loanId/);
    await expect(h.makeRequest(`${BASE}/x`, anyArg("DELETE"), null, "Offer")).rejects.toThrow(
      new TypeError("Unsupported HTTP method: DELETE"),
    );
    await expect(h.makeRequest(`${BASE}/x`, "GET", null, "NoSuchModel")).rejects.toThrow(
      new TypeError("Unknown model type: NoSuchModel"),
    );
    await expect(h.makeRequest(`${BASE}/x`, "GET", null, "Offer", "NoSuchModel")).rejects.toThrow(
      new TypeError("Unknown model type: NoSuchModel"),
    );
    expect(sent).toEqual([]);
  });

  it("refuses a URL whose path has a dot segment (also %2e, %2E), or user info, with a TypeError; nothing is signed or sent", async () => {
    const seen: string[] = [];
    const base = await serve((req, res) => (seen.push(req.url!), res.writeHead(404).end()));
    const steps: string[] = [];
    const spySigner: AWSSigner = {
      generateSignature: async (...args) => (steps.push("sign"), signer.generateSignature(...args)),
    };
    const spyHandler = Object.assign(Object.create(messageHandler) as LPGMessageHandler, {
      signAndEncrypt: async (payload: string) => (steps.push("encrypt"), messageHandler.signAndEncrypt(payload)),
    });
    const h = new LPGRequestHandler(spyHandler, spySigner, "partner-api-key"); // the default transport, fetch
    const paths = [
      "/v1.1/a/../offers/o",
      "/v1.1/./offers/o",
      "/v1.1/offers/o/..",
      "/v1.1/%2e%2e/offers/o",
      "/v1.1/%2E/offers/o",
      "/v1.1/.%2E/o",
      "/v1.1/%2e?x=1",
    ];
    for (const path of paths) {
      for (const method of ["GET", "POST"] as const) {
        const e = await rejection(h.makeRequest(base + path, method, { offerId: "o" }, "Offer"));
        expect([e.constructor, e.message], path).toEqual([
          TypeError,
          expect.stringMatching(/^URL path would change when sent: dot segment /),
        ]);
      }
    }
    for (const url of [base.replace("//", "//u:s3cret@"), new URL(base.replace("//", "//u@"))]) {
      const e = await rejection(h.makeRequest(url, "POST", { offerId: "o" }, "Offer"));
      expect([e.constructor, e.message]).toEqual([TypeError, "The URL must not contain user info"]);
    }
    expect([seen, steps]).toEqual([[], []]);
    // The same server receives a request without a dot segment (so the refusals above were not connection failures).
    expect(await rejection(h.makeRequest(`${base}/v1.1/offers/o`, "POST", { offerId: "o" }, "Offer"))).toBeInstanceOf(
      LPGNotFoundError,
    );
    expect([seen, steps]).toEqual([["/v1.1/offers/o"], ["encrypt", "sign"]]);
  });

  it("refuses a URL that is neither a primitive string nor a URL (a String object, an object with a toString or with URL.prototype as its prototype), before the path check; nothing is signed or sent", async () => {
    const seen: string[] = [];
    const base = await serve((req, res) => (seen.push(req.url!), res.writeHead(404).end()));
    const steps: string[] = [];
    const spySigner: AWSSigner = {
      generateSignature: async (...args) => (steps.push("sign"), signer.generateSignature(...args)),
    };
    const h = new LPGRequestHandler(messageHandler, spySigner, "partner-api-key"); // the default transport, fetch
    const dotted = `${base}/v1.1/a/../offers/o`; // fetch would send /v1.1/offers/o
    const lookalike = Object.setPrototypeOf({ toString: () => dotted }, URL.prototype) as unknown;
    expect(lookalike instanceof URL).toBe(true);
    for (const url of [
      new String(dotted),
      { toString: () => dotted },
      lookalike,
      new String(`${base}/v1.1/offers/o`),
      5,
    ]) {
      const e = await rejection(h.makeRequest(url as never, "GET", undefined, "Offer"));
      expect([e.constructor, e.message], String(url)).toEqual([
        TypeError,
        "url must be a string or a URL (for a URL from another realm or a URL polyfill, pass its href)",
      ]);
    }
    expect([seen, steps]).toEqual([[], []]);
    // A URL instance is sent as it is (already parsed: its path is what fetch sends).
    expect(await rejection(h.makeRequest(new URL(dotted), "GET", undefined, "Offer"))).toBeInstanceOf(LPGNotFoundError);
    expect([seen, steps]).toEqual([["/v1.1/offers/o"], ["sign"]]);
    // A URL subclass is sent by its href, not by its own toString.
    class Spoofed extends URL {
      override toString(): string {
        return `${base}/v1.1/a/../other`;
      }
    }
    expect(
      await rejection(h.makeRequest(new Spoofed(`${base}/v1.1/offers/o`), "GET", undefined, "Offer")),
    ).toBeInstanceOf(LPGNotFoundError);
    expect([seen, steps]).toEqual([
      ["/v1.1/offers/o", "/v1.1/offers/o"],
      ["sign", "sign"],
    ]);
  });

  it("ignores blanks and control characters around a URL string, as new URL and Java's java.net.URL do (sent and signed trimmed)", async () => {
    for (const url of [
      ` ${BASE}/offers/o`,
      `${BASE}/offers/o `,
      `\t\n${BASE}/offers/o\r\n`,
      `${BASE}/offers/o\u0000`,
    ]) {
      const { h, sent } = handler('{"offerId":"o"}');
      await h.makeRequest(url, "GET", undefined, "Offer");
      expect(
        sent.map((s) => s.request.url),
        JSON.stringify(url),
      ).toEqual([`${BASE}/offers/o`]);
    }
    // Inside the string, the refusals stay (a tab, or a dot segment before a trailing blank).
    for (const url of [`${BASE}/off\ters/o `, ` ${BASE}/a/../offers/o `]) {
      const { h, sent } = handler();
      expect((await rejection(h.makeRequest(url, "GET", undefined, "Offer"))).constructor, JSON.stringify(url)).toBe(
        TypeError,
      );
      expect(sent).toEqual([]);
    }
  });

  it("is used through Java's RequestHandler interface, which a partner can also implement", async () => {
    const mine: RequestHandler = { makeRequest: async () => ({ mine: true }) };
    const handlers: RequestHandler[] = [handler('{"offerId":"o1"}').h, mine];
    expect(
      await Promise.all(handlers.map((h) => h.makeRequest(`${BASE}/offers/o1`, "GET", null, "Offer"))),
    ).toMatchObject([{ offerId: "o1" }, { mine: true }]);
  });

  it("a session token or authorization value that cannot be a header value is refused before sending", async () => {
    const badToken = handler("{}", {
      signer: new AWSSigV4Signer(
        () => "ASIATEST",
        () => "secret",
        () => "tok\nen",
        () => "us-east-1",
      ),
    });
    await expect(badToken.h.makeRequest(`${BASE}/offers/o`, "GET", null, "Offer")).rejects.toThrow(
      new TypeError("The AWS session token contains characters that cannot be sent in a header (visible ASCII only)"),
    );
    for (const value of ["AWS4 line\nbreak", anyArg(undefined)]) {
      const badAuth = handler("{}", { signer: { generateSignature: async () => value } });
      await expect(badAuth.h.makeRequest(`${BASE}/offers/o`, "GET", null, "Offer")).rejects.toThrow(
        new TypeError("The signer's authorization value contains characters that cannot be sent in a header"),
      );
      expect(badAuth.sent).toEqual([]);
    }
    expect(badToken.sent).toEqual([]);
  });

  it("an envelope that does not open or a payload that does not decode carries the response info", async () => {
    const sealed = async (json: string) => sealResponse(json, P);
    for (const body of [async () => "not-a-jwe", async () => sealed('{"offerId":{"not":"a string"}}')]) {
      const h = new LPGRequestHandler(messageHandler, signer, "k", {
        transport: async () => ({
          status: 200,
          statusText: "OK",
          headers: { "x-amzn-requestid": "req-3" },
          body: await body(),
        }),
      });
      expect(await rejection(h.makeRequest(`${BASE}/offers/o`, "GET", null, "Offer"))).toMatchObject({
        status: 200,
        requestId: "req-3",
      });
    }
  });

  it("an empty session token from the supplier is sent empty and signed, as Java's signer sets it", async () => {
    const { h, sent } = handler("{}", {
      signer: new AWSSigV4Signer(
        () => "ASIATEST",
        () => "secret",
        () => "",
        () => "us-east-1",
      ),
    });
    await h.makeRequest(`${BASE}/offers/o`, "GET", null, "Offer");
    expect([
      sent[0].request.headers["x-amz-security-token"],
      sent[0].request.headers.authorization.includes("x-amz-security-token"),
    ]).toEqual(["", true]);
  });

  it("a GET ignores a payload (it is not encoded, so even an invalid one is not refused)", async () => {
    const { h, sent } = handler("{}");
    await h.makeRequest(`${BASE}/offers/o`, "GET", { notAnOfferMember: 1 }, "Offer");
    expect("body" in sent[0].request).toBe(false);
  });
});

describe("new LPGRequestHandler", () => {
  it("null arguments are refused here, with Java's non-null message (Java's constructor takes them and fails on the first request)", () => {
    expect(() => new LPGRequestHandler(anyArg(null), signer, "k")).toThrow(notNull("messageHandler"));
    expect(() => new LPGRequestHandler(messageHandler, anyArg(undefined), "k")).toThrow(notNull("awsSigner"));
    expect(() => new LPGRequestHandler(messageHandler, signer, anyArg(null))).toThrow(notNull("apiKey"));
  });

  it("the API key must be a visible-ASCII string (it is a header value; the message never echoes it)", () => {
    for (const k of ["", "has space", "tab\t", "café", anyArg(42)]) {
      expect(() => new LPGRequestHandler(messageHandler, signer, k)).toThrow(
        new TypeError("apiKey must be visible ASCII (no spaces, control or non-ASCII characters)"),
      );
    }
  });

  it("timeoutMs: an integer from 1 to 2147483647, passed to the transport", async () => {
    for (const t of [0, -1, 1.5, 2 ** 31, Number.NaN, anyArg("20")]) {
      expect(() => new LPGRequestHandler(messageHandler, signer, "k", { timeoutMs: t })).toThrow(
        new TypeError("timeoutMs must be an integer from 1 to 2147483647"),
      );
    }
    for (const t of [1, 2 ** 31 - 1]) {
      const { h, sent } = handler("{}", { timeoutMs: t });
      await h.makeRequest(`${BASE}/offers/o`, "GET", null, "Offer");
      expect(sent[0].timeoutMs).toBe(t);
    }
  });
});
