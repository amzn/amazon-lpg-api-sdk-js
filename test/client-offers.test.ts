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
 * The client's offer methods (src/client/client.ts, offers): the route and method each sends, the request payload
 * (as the gateway opens it), the required arguments (Java's non-null message) and the response, against the fake
 * gateway (test/setup/fake-gateway.ts). The test-only routes (/test/...) are refused on production endpoints.
 */
import { describe, expect, it } from "vitest";
import { LPGInvalidRequestError, LPGInvalidResponseError, LPGUnknownError, Messages } from "../src/errors/errors.js";
import { Decimal } from "../src/model/decimal.js";
import type { CreateOfferAsyncRequest, Offer } from "../src/model/models.js";
import { anyArg, notNull, rejection } from "./setup/assert.js";
import { FakeGateway } from "./setup/fake-gateway.js";

describe("getOffer, generatePerformanceDataAuthToken", () => {
  it("GET /v1.1/offers/:id: the decoded offer", async () => {
    const g = new FakeGateway().on("GET", "/v1.1/offers/o1", {
      json: '{"offerId":"o1","offerStatus":"OPEN","details":{"term":12,"minApr":0.10},"newMember":1}',
    });
    const offer = await (await g.client()).getOffer("o1");
    expect([offer.offerId, offer.offerStatus, offer.details?.term, offer.details?.minApr?.toString()]).toEqual([
      "o1",
      "OPEN",
      12,
      "0.10",
    ]);
    expect([g.routes(), g.seen[0].body]).toEqual([["GET /v1.1/offers/o1"], undefined]);
  });

  it("POST .../generatePerformanceDataAuthToken with an empty body: the token, or undefined when absent", async () => {
    const g = new FakeGateway().on(
      "POST",
      "/v1.1/offers/o1/generatePerformanceDataAuthToken",
      { json: '{"authToken":"t-1"}' },
      { json: "{}" },
    );
    const c = await g.client();
    expect(await c.generatePerformanceDataAuthToken("o1")).toBe("t-1");
    expect(await c.generatePerformanceDataAuthToken("o1")).toBeUndefined();
    expect(g.seen.map((s) => s.body)).toEqual(["", ""]);
  });

  it("a null ID: Java's non-null message, nothing sent", async () => {
    const g = new FakeGateway();
    const c = await g.client();
    await expect(c.getOffer(anyArg(null))).rejects.toThrow(notNull("offerId"));
    await expect(c.generatePerformanceDataAuthToken(anyArg(undefined))).rejects.toThrow(notNull("offerId"));
    expect(g.seen).toEqual([]);
  });
});

describe("createOffer (test route: POST /test/offers)", () => {
  const offer = (): Offer => ({
    marketplaceCountry: "US",
    productCode: "LOAN",
    partnerCode: "P1",
    offerId: "not-sent",
    offerStatus: "OPEN",
    details: {
      termUnit: "MONTH",
      minAmount: Decimal.from("100"),
      maxAmount: Decimal.from("1E+4"),
      currency: "USD",
      expireOn: new Date("2026-12-31T00:00:00Z"),
      heuristicVersion: "not-sent",
    },
  });

  it("sends the offer's marketplace, product, partner and details (term 0 when unset), plus merchantId and idempotencyKey", async () => {
    const g = new FakeGateway().on("POST", "/test/offers", { json: '{"offerId":"new-1"}' });
    const created = await (await g.client()).createOffer(offer(), "m1", "idem-1");
    expect(created.offerId).toBe("new-1");
    expect(g.routes()).toEqual(["POST /test/offers"]);
    expect(g.lastPayload()).toBe(
      '{"details":{"currency":"USD","expireOn":"2026-12-31T00:00:00.000Z","maxAmount":1E+4,"minAmount":100,"term":0,"termUnit":"MONTH"},"idempotencyKey":"idem-1","marketplaceCountry":"US","merchantId":"m1","partnerCode":"P1","productCode":"LOAN"}',
    );
  });

  it("copies every detail Java's builder copies, each to its own member", async () => {
    const g = new FakeGateway().on("POST", "/test/offers", { json: "{}" });
    const n = (s: string) => Decimal.from(s);
    const details = {
      term: 12,
      termUnit: "MONTH",
      minRepaymentRate: n("0.01"),
      maxRepaymentRate: n("0.02"),
      minApr: n("0.03"),
      maxApr: n("0.04"),
      minInterest: n("5"),
      maxInterest: n("6"),
      minAmount: n("7"),
      maxAmount: n("8"),
      currency: "EUR",
      expireOn: new Date("2027-01-02T03:04:05.006Z"),
      automatedRepaymentsRequired: false,
    };
    await (await g.client()).createOffer({ ...offer(), details }, "m1", "idem-1");
    expect(JSON.parse(g.lastPayload()).details).toEqual({
      term: 12,
      termUnit: "MONTH",
      minRepaymentRate: 0.01,
      maxRepaymentRate: 0.02,
      minApr: 0.03,
      maxApr: 0.04,
      minInterest: 5,
      maxInterest: 6,
      minAmount: 7,
      maxAmount: 8,
      currency: "EUR",
      expireOn: "2027-01-02T03:04:05.006Z",
      automatedRepaymentsRequired: false,
    });
  });

  it("required: offer, merchantId, idempotencyKey, offer.details and its expireOn; an unknown offerStatus is refused; nothing sent", async () => {
    const g = new FakeGateway();
    const c = await g.client();
    await expect(c.createOffer(anyArg(null), "m", "k")).rejects.toThrow(notNull("offer"));
    await expect(c.createOffer(offer(), anyArg(null), "k")).rejects.toThrow(notNull("merchantId"));
    await expect(c.createOffer(offer(), "m", anyArg(undefined))).rejects.toThrow(notNull("idempotencyKey"));
    await expect(c.createOffer({ ...offer(), details: undefined }, "m", "k")).rejects.toThrow(notNull("offer.details"));
    await expect(c.createOffer({ ...offer(), details: { termUnit: "DAY" } }, "m", "k")).rejects.toThrow(
      notNull("offer.details.expireOn"),
    );
    await expect(c.createOffer({ ...offer(), offerStatus: "EXPIRED" }, "m", "k")).rejects.toThrow(
      /^offer\.offerStatus is "EXPIRED", which is not one of the OfferStatus values/,
    );
    await expect(c.createOffer(anyArg("an offer"), "m", "k")).rejects.toThrow(new TypeError("offer must be an object"));
    expect(g.seen).toEqual([]);
  });

  it("a null offerStatus is not checked (it is not sent)", async () => {
    const g = new FakeGateway().on("POST", "/test/offers", { json: "{}" });
    await (await g.client()).createOffer({ ...offer(), offerStatus: anyArg(null) }, "m", "k");
    expect(g.seen).toHaveLength(1);
  });

  it("not on a production endpoint", async () => {
    const g = new FakeGateway();
    const e = await rejection((await g.client({ endpoint: "NA_PROD" })).createOffer(offer(), "m", "k"));
    expect([e.constructor, e.message, g.seen.length]).toEqual([LPGInvalidRequestError, Messages.PROD_TEST_ROUTE, 0]);
    const r = await rejection((await g.client({ endpoint: "EU_PROD" })).getRedirectUrl("o1"));
    expect([r.message, g.seen.length]).toEqual([Messages.PROD_TEST_ROUTE, 0]);
  });

  it("a details member the model does not have, or of the wrong type, is refused (it would be dropped)", async () => {
    const c = await new FakeGateway().client();
    await expect(
      c.createOffer({ ...offer(), details: anyArg({ ...offer().details, minApR: 1 }) }, "m", "k"),
    ).rejects.toThrow(/minApR/);
    await expect(
      c.createOffer({ ...offer(), details: anyArg({ ...offer().details, term: "12" }) }, "m", "k"),
    ).rejects.toThrow(/details\.term must/); // checked by the encoder, before anything is sent
  });
});

describe("createOfferAsync (POST /v1.1/offers)", () => {
  const request = (): CreateOfferAsyncRequest => ({
    offerType: "NEW",
    merchantId: "m1",
    details: { termUnit: "DAY", term: 30, minApr: Decimal.from("0.05") },
  });

  it("sends the request as given and returns the async response", async () => {
    const g = new FakeGateway().on("POST", "/v1.1/offers", { json: '{"responseCode":"ACCEPTED","requestId":"r-1"}' });
    expect(await (await g.client()).createOfferAsync(request())).toMatchObject({
      responseCode: "ACCEPTED",
      requestId: "r-1",
    });
    expect(g.lastPayload()).toBe(
      '{"details":{"minApr":0.05,"term":30,"termUnit":"DAY"},"merchantId":"m1","offerType":"NEW"}',
    );
    const all: CreateOfferAsyncRequest = {
      ...request(),
      marketplaceCountry: "US",
      productCode: "LOAN",
      partnerCode: "P1",
      idempotencyKey: "k1",
      referenceCreditApprovalId: "c1",
      details: { termUnit: "DAY", expireOn: "2027-01-01" },
    };
    await (await g.client()).createOfferAsync(all);
    expect(JSON.parse(g.lastPayload())).toEqual({
      offerType: "NEW",
      merchantId: "m1",
      marketplaceCountry: "US",
      productCode: "LOAN",
      partnerCode: "P1",
      idempotencyKey: "k1",
      referenceCreditApprovalId: "c1",
      details: { term: 0, termUnit: "DAY", expireOn: "2027-01-01" },
    });
  });

  it("an offerType or termUnit the SDK does not know, or a member the model does not have: a TypeError naming it, nothing sent", async () => {
    const g = new FakeGateway();
    const c = await g.client();
    await expect(c.createOfferAsync({ ...request(), offerType: "SOMETHING" })).rejects.toThrow(
      /^CreateOfferAsyncRequest\.offerType is "SOMETHING"/,
    );
    await expect(c.createOfferAsync({ ...request(), details: { termUnit: anyArg("FORTNIGHT") } })).rejects.toThrow(
      /^CreateOfferAsyncRequest\.details\.termUnit is "FORTNIGHT"/,
    );
    await expect(c.createOfferAsync(anyArg({ ...request(), extra: 1 }))).rejects.toThrow(/extra/);
    expect(g.seen).toEqual([]);
  });

  it("required: the request, offerType, details, details.termUnit; nothing sent", async () => {
    const g = new FakeGateway();
    const c = await g.client();
    await expect(c.createOfferAsync(anyArg(null))).rejects.toThrow(notNull("createOfferRequest"));
    await expect(c.createOfferAsync({ ...request(), offerType: anyArg(undefined) })).rejects.toThrow(
      notNull("createOfferRequest.offerType"),
    );
    await expect(c.createOfferAsync({ ...request(), details: anyArg(null) })).rejects.toThrow(
      notNull("createOfferRequest.details"),
    );
    await expect(c.createOfferAsync({ ...request(), details: anyArg({ term: 1 }) })).rejects.toThrow(
      notNull("createOfferRequest.details.termUnit"),
    );
    expect(g.seen).toEqual([]);
  });
});

describe("inquireOffer, getRedirectUrl (test routes)", () => {
  it("inquireOffer: PUT /test/offers/:id with an empty body", async () => {
    const g = new FakeGateway().on("PUT", "/test/offers/o1", { json: '{"offerId":"o1","offerStatus":"INQUIRED"}' });
    expect((await (await g.client()).inquireOffer("o1")).offerStatus).toBe("INQUIRED");
    expect([g.routes(), g.seen[0].body]).toEqual([["PUT /test/offers/o1"], ""]);
    await expect((await g.client()).inquireOffer(anyArg(null))).rejects.toThrow(notNull("offerId"));
  });

  it("getRedirectUrl: GET /test/offers/:id/redirect, the URL parsed", async () => {
    const g = new FakeGateway().on("GET", "/test/offers/o1/redirect", {
      json: '{"redirectUrl":"https://partner.example/apply?o=1"}',
    });
    const url = await (await g.client()).getRedirectUrl("o1");
    expect([url instanceof URL, url.href]).toEqual([true, "https://partner.example/apply?o=1"]);
    await expect((await g.client()).getRedirectUrl(anyArg(null))).rejects.toThrow(notNull("offerId"));
  });

  it("getRedirectUrl: no URL, an unparsable one, or a protocol java.net.URL has no handler for: LPGUnknownError with the response", async () => {
    const g = new FakeGateway().on(
      "GET",
      "/test/offers/o1/redirect",
      { json: "{}" },
      { json: '{"redirectUrl":"not a url"}' },
      { json: '{"redirectUrl":"javascript:alert(1)"}' },
    );
    const c = await g.client();
    const missing = await rejection(c.getRedirectUrl("o1"));
    expect([missing.constructor, missing.message, (missing as LPGUnknownError).status]).toEqual([
      LPGUnknownError,
      "Invalid redirect URL in the response",
      200,
    ]);
    expect(missing.cause).toEqual(notNull("redirectUrl"));
    const bad = await rejection(c.getRedirectUrl("o1"));
    expect([bad.message, bad.cause instanceof TypeError]).toEqual(["Invalid redirect URL in the response", true]);
    const js = await rejection(c.getRedirectUrl("o1"));
    expect([js.constructor, js.message]).toEqual([
      LPGUnknownError,
      "Invalid redirect URL in the response: unknown protocol",
    ]);
  });

  it("every protocol java.net.URL accepts is returned", async () => {
    const urls = [
      "http://h/",
      "https://h/",
      "ftp://h/",
      "file:///tmp/x",
      "jar:file:/a.jar!/b",
      "mailto:a@b.example",
      "jrt:/java.base",
      "jmod:/x",
    ];
    const g = new FakeGateway().on(
      "GET",
      "/test/offers/o1/redirect",
      ...urls.map((u) => ({ json: JSON.stringify({ redirectUrl: u }) })),
    );
    const c = await g.client();
    for (const u of urls) expect((await c.getRedirectUrl("o1")).href).toBe(new URL(u).href);
  });
});

describe("a decoded response the SDK cannot read", () => {
  it("is an LPGInvalidResponseError with the response (here: an object where the offer has a string)", async () => {
    const g = new FakeGateway().on("GET", "/v1.1/offers/o1", {
      json: '{"offerId":{"not":"a string"}}',
      headers: { "x-amzn-requestid": "req-7" },
    });
    const e = await rejection((await g.client()).getOffer("o1"));
    expect(e).toBeInstanceOf(LPGInvalidResponseError);
    expect(e).toMatchObject({ status: 200, requestId: "req-7" });
  });
});
