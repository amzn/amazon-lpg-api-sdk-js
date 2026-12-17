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
 * The client's application methods (src/client/client.ts, applications) against the fake gateway
 * (test/setup/fake-gateway.ts): the plain routes, the composite helpers (GET, change, PUT the whole object back,
 * members the SDK does not model included), Java overload resolution at run time (argument count and types; a null
 * where same-arity overloads differ is ambiguous, as javac refuses it), and the enum and argument checks before any
 * request.
 */
import { describe, expect, it } from "vitest";
import {
  LPGConflictError,
  LPGInvalidRequestError,
  LPGInvalidResponseError,
  type LPGRequestError,
  Messages,
} from "../src/errors/errors.js";
import { Decimal } from "../src/model/decimal.js";
import { anyArg, notNull, rejection } from "./setup/assert.js";
import { FakeGateway, callAny as untyped } from "./setup/fake-gateway.js";

const APP =
  '{"applicationId":"a1","applicationStatus":"CREATED","offerId":"o1","version":4,"details":{"currency":"USD"},"futureMember":{"x":1}}';
const ON = new Date("2026-03-04T05:06:07.008Z");
/** A gateway with application a1 to read, and a PUT that answers `{"applicationId":"a1"}`. */
const withApp = (json = APP) =>
  new FakeGateway()
    .on("GET", "/v1.1/applications/a1", { json })
    .on("PUT", "/v1.1/applications/a1", { json: '{"applicationId":"a1"}' });
const written = (g: FakeGateway) => g.lastPayload();
const APPROVE = '{"applicationId":"a1","details":{"automatedRepaymentsEnabled":true}}';

describe("getApplication, createApplication(application), updateApplication", () => {
  it("GET, POST and PUT the application as given", async () => {
    const g = withApp().on("POST", "/v1.1/applications", { json: '{"applicationId":"a2"}' });
    const c = await g.client();
    expect((await c.getApplication("a1")).details?.currency).toBe("USD");
    expect((await c.createApplication({ offerId: "o1", applicationStatus: "CREATED" })).applicationId).toBe("a2");
    await c.updateApplication({ applicationId: "a1", applicationStatus: "RECEIVED" });
    expect(g.routes()).toEqual(["GET /v1.1/applications/a1", "POST /v1.1/applications", "PUT /v1.1/applications/a1"]);
    expect(g.payloads().slice(1)).toEqual([
      { applicationStatus: "CREATED", offerId: "o1", version: 0 },
      { applicationId: "a1", applicationStatus: "RECEIVED", version: 0 },
    ]);
  });

  it("updateApplication: the ID in the URL is the application's own and is checked; the application must be a model", async () => {
    const g = new FakeGateway();
    const c = await g.client();
    expect(await rejection(c.updateApplication({ applicationId: "../a1" }))).toMatchObject({
      message: Messages.INVALID_RESOURCE_ID,
    });
    expect(await rejection(c.updateApplication({}))).toBeInstanceOf(LPGInvalidRequestError);
    expect(await rejection(c.updateApplication(anyArg("text")))).toBeInstanceOf(TypeError);
    expect(await rejection(c.updateApplication(anyArg(null)))).toMatchObject({ message: Messages.INVALID_RESOURCE_ID }); // Java reads the ID first: a plain NullPointerException there
    await expect(c.getApplication(anyArg(null))).rejects.toThrow(notNull("applicationId"));
    await expect(c.createApplication(anyArg(null))).rejects.toThrow(TypeError);
    expect(g.seen).toEqual([]);
  });
});

describe("createApplication(offerId, createdOn)", () => {
  it("reads the offer, then creates a CREATED application with the offer's marketplace, product, partner and terms", async () => {
    const offer =
      '{"offerId":"o1","marketplaceCountry":"US","productCode":"LOAN","partnerCode":"P1","offerStatus":"OPEN","details":{"term":12,"termUnit":"MONTH","minApr":0.05,"maxAmount":1E+4,"currency":"USD","heuristicVersion":"h"}}';
    const g = new FakeGateway()
      .on("GET", "/v1.1/offers/o1", { json: offer })
      .on("POST", "/v1.1/applications", { json: '{"applicationId":"a9"}' });
    expect((await (await g.client()).createApplication("o1", ON)).applicationId).toBe("a9");
    expect(g.routes()).toEqual(["GET /v1.1/offers/o1", "POST /v1.1/applications"]);
    expect(written(g)).toBe(
      '{"applicationStatus":"CREATED","details":{"approvedTerm":0,"createdOn":"2026-03-04T05:06:07.008Z","currency":"USD","offerMaxAmount":1E+4,"offerMinApr":0.05,"offerTerm":12,"offerTermUnit":"MONTH","requestTerm":0},"marketplaceCountry":"US","offerId":"o1","partnerCode":"P1","productCode":"LOAN","version":0}',
    );
  });

  it("copies each of the offer's terms to its own application member", async () => {
    const details =
      '{"term":12,"termUnit":"MONTH","minRepaymentRate":0.01,"maxRepaymentRate":0.02,"minAmount":3,"maxAmount":4,"minApr":0.05,"maxApr":0.06,"minInterest":7,"maxInterest":8,"currency":"EUR"}';
    const g = new FakeGateway()
      .on("GET", "/v1.1/offers/o1", { json: `{"offerId":"o1","details":${details}}` })
      .on("POST", "/v1.1/applications", { json: "{}" });
    await (await g.client()).createApplication("o1", ON);
    expect(JSON.parse(g.lastPayload()).details).toEqual({
      approvedTerm: 0,
      createdOn: "2026-03-04T05:06:07.008Z",
      requestTerm: 0,
      currency: "EUR",
      offerTerm: 12,
      offerTermUnit: "MONTH",
      offerMinRepaymentRate: 0.01,
      offerMaxRepaymentRate: 0.02,
      offerMinAmount: 3,
      offerMaxAmount: 4,
      offerMinApr: 0.05,
      offerMaxApr: 0.06,
      offerMinInterest: 7,
      offerMaxInterest: 8,
    });
  });

  it("an offer without details still creates one (term 0); an unknown enum value in the offer stops it before the write", async () => {
    const g = new FakeGateway()
      .on(
        "GET",
        "/v1.1/offers/o1",
        { json: '{"offerId":"o1"}' },
        { json: '{"offerId":"o1","offerStatus":"NEW_STATUS"}' },
      )
      .on("POST", "/v1.1/applications", { json: "{}" });
    const c = await g.client();
    await c.createApplication("o1", ON);
    expect(written(g)).toBe(
      '{"applicationStatus":"CREATED","details":{"approvedTerm":0,"createdOn":"2026-03-04T05:06:07.008Z","offerTerm":0,"requestTerm":0},"offerId":"o1","version":0}',
    );
    const e = await rejection(c.createApplication("o1", ON));
    expect([e.constructor, (e as LPGInvalidResponseError).status]).toEqual([LPGInvalidResponseError, 200]);
    expect(g.routes()).toEqual(["GET /v1.1/offers/o1", "POST /v1.1/applications", "GET /v1.1/offers/o1"]);
  });

  it("required: offerId and a valid createdOn, before the GET", async () => {
    const g = new FakeGateway();
    const c = await g.client();
    await expect(c.createApplication(anyArg(null), ON)).rejects.toThrow(notNull("offerId"));
    await expect(c.createApplication("o1", anyArg(null))).rejects.toThrow(notNull("createdOn"));
    await expect(c.createApplication("o1", new Date(Number.NaN))).rejects.toThrow(
      new TypeError("createdOn must be a valid Date"),
    );
    expect(g.seen).toEqual([]);
  });
});

describe("receiveApplication and approveApplicationWithPendingSellerAction (two overloads each)", () => {
  it("APR terms: GET, then PUT the whole application with RECEIVED, the date and terms (unmodelled members kept)", async () => {
    const g = withApp();
    await (await g.client()).receiveApplication("a1", ON, 12, "MONTH", Decimal.from("500"), "0.07");
    expect(g.routes()).toEqual(["GET /v1.1/applications/a1", "PUT /v1.1/applications/a1"]);
    expect(written(g)).toBe(
      '{"applicationId":"a1","applicationStatus":"RECEIVED","details":{"approvedTerm":0,"currency":"USD","offerTerm":0,"receivedOn":"2026-03-04T05:06:07.008Z","requestAmount":500,"requestApr":0.07,"requestTerm":12,"requestTermUnit":"MONTH"},"futureMember":{"x":1},"offerId":"o1","version":4}',
    );
  });

  it("repayment-rate terms (7 arguments): the unit and amount may be absent", async () => {
    const g = withApp('{"applicationId":"a1"}');
    await (await g.client()).approveApplicationWithPendingSellerAction("a1", ON, 6, undefined, "0.1", undefined, 25n);
    expect(written(g)).toBe(
      '{"applicationId":"a1","applicationStatus":"APPROVED_WITH_PENDING_SELLER_ACTION","details":{"approvedTerm":0,"approvedWithPendingSellerActionOn":"2026-03-04T05:06:07.008Z","offerTerm":0,"requestInterest":25,"requestRepaymentRate":0.1,"requestTerm":6},"version":0}',
    );
  });

  it("checks before the GET: required values, the term (a Java int) and decimals (a JS number is refused)", async () => {
    const g = new FakeGateway();
    const c = await g.client();
    await expect(c.receiveApplication(anyArg(null), ON, 1, "DAY", "1", "1")).rejects.toThrow(notNull("applicationId"));
    await expect(c.receiveApplication("a1", anyArg(null), 1, "DAY", "1", "1")).rejects.toThrow(notNull("receivedOn"));
    await expect(c.receiveApplication("a1", ON, 1, anyArg(null), "1", "1")).rejects.toThrow(
      notNull("requestedTermUnit"),
    );
    await expect(c.receiveApplication("a1", ON, 1, "DAY", "1", anyArg(null))).rejects.toThrow(notNull("requestedApr"));
    await expect(c.receiveApplication("a1", ON, 1, undefined, "1", undefined, anyArg(null))).rejects.toThrow(
      notNull("requestedInterest"),
    );
    await expect(c.receiveApplication("a1", ON, 1.5, "DAY", "1", "1")).rejects.toThrow(TypeError);
    await expect(c.receiveApplication("a1", ON, 1, "DAY", anyArg(1.5), "1")).rejects.toThrow(/never a JS number/);
    await expect(c.receiveApplication("a1", anyArg("2026-01-01"), 1, "DAY", "1", "1")).rejects.toThrow(
      new TypeError("receivedOn must be a valid Date"),
    );
    await expect(
      c.approveApplication("a1", new Date("+010000-01-01T00:00:00Z"), 1, "DAY", "1", "1", undefined, undefined),
    ).rejects.toThrow(/approvedOn must be a Date in the years 0001 to 9999/);
    await expect(c.confirmApplication("a1", anyArg("today"))).rejects.toThrow(
      new TypeError("confirmedOn must be a valid Date"),
    );
    expect(g.seen).toEqual([]);
  });

  it("a trailing undefined counts as an argument: 7 arguments select the repayment-rate overload", async () => {
    const c = await new FakeGateway().client();
    await expect(untyped(c, "receiveApplication")("a1", ON, 12, "MONTH", "500", "0.07", undefined)).rejects.toThrow(
      notNull("requestedInterest"),
    );
  });
});

describe("approveApplication (four overloads)", () => {
  /** The application written back after approveApplication(...args) on APPROVE, parsed. */
  const approved = async (...args: unknown[]) => {
    const g = withApp(APPROVE);
    await untyped(await g.client(), "approveApplication")(...args);
    return written(g);
  };
  const details = async (...args: unknown[]) =>
    (JSON.parse(await approved(...args)) as { details: Record<string, unknown> }).details;

  it("APR terms with the account flags; automatedRepaymentsEnabled kept as read", async () => {
    expect(await approved("a1", ON, 12, "MONTH", "1000", "0.05", true, undefined)).toBe(
      '{"applicationId":"a1","applicationStatus":"APPROVED","details":{"accountLockRequired":true,"approvedAmount":1000,"approvedApr":0.05,"approvedOn":"2026-03-04T05:06:07.008Z","approvedTerm":12,"approvedTermUnit":"MONTH","automatedRepaymentsEnabled":true,"offerTerm":0,"requestTerm":0},"version":0}',
    );
  });

  it("repayment-rate terms; the overloads with automatedRepaymentsEnabled set it (undefined clears it)", async () => {
    expect(await approved("a1", ON, 12, undefined, "0.1", "1000", "20", false, false)).toBe(
      '{"applicationId":"a1","applicationStatus":"APPROVED","details":{"accountChangeRequired":false,"accountLockRequired":false,"approvedAmount":1000,"approvedInterest":20,"approvedOn":"2026-03-04T05:06:07.008Z","approvedRepaymentRate":0.1,"approvedTerm":12,"automatedRepaymentsEnabled":true,"offerTerm":0,"requestTerm":0},"version":0}',
    );
    expect(
      (await details("a1", ON, 12, "MONTH", "1000", "0.05", true, undefined, false)).automatedRepaymentsEnabled,
    ).toBe(false);
    expect(
      (await details("a1", ON, 12, undefined, "0.1", "1000", "20", undefined, undefined, undefined))
        .automatedRepaymentsEnabled,
    ).toBeUndefined();
  });

  it("a non-boolean flag is refused before the GET", async () => {
    const g = new FakeGateway();
    const c = untyped(await g.client(), "approveApplication");
    await expect(c("a1", ON, 12, "MONTH", "1000", "0.05", true, "yes")).rejects.toThrow(TypeError);
    await expect(c("a1", ON, 12, undefined, "0.1", "1000", "20", undefined, undefined, 1)).rejects.toThrow(TypeError);
    await expect(c("a1", ON, 12, anyArg(null), "1000", "0.05", true, undefined)).rejects.toThrow(
      notNull("approvedTermUnit"),
    );
    expect(g.seen).toEqual([]);
  });

  it("a status change LPG refuses (the server enforces the transitions) is the typed error for its status, after one GET and one PUT", async () => {
    const REJECTED = '{"applicationId":"a1","applicationStatus":"REJECTED","version":5}';
    const refusal = '{"message":"Invalid status transition from REJECTED to APPROVED"}';
    for (const [status, ErrorClass] of [
      [400, LPGInvalidRequestError],
      [409, LPGConflictError],
    ] as const) {
      const g = new FakeGateway()
        .on("GET", "/v1.1/applications/a1", { json: REJECTED })
        .on("PUT", "/v1.1/applications/a1", { status, raw: refusal });
      const c = await g.client();
      const e = await rejection(
        c.approveApplication("a1", ON, 12, "MONTH", Decimal.from("1000"), Decimal.from("0.05"), true, undefined),
      );
      expect([e.constructor, (e as LPGRequestError).status, (e as LPGRequestError).body]).toEqual([
        ErrorClass,
        status,
        refusal,
      ]);
      // The record read, status changed, was sent once; nothing is retried.
      expect(g.seen.map((r) => r.method)).toEqual(["GET", "PUT"]);
      expect(JSON.parse(written(g))).toMatchObject({ applicationId: "a1", applicationStatus: "APPROVED", version: 5 });
    }
  });
});

describe("overload resolution (as javac decides at compile time)", () => {
  it("an argument count no overload takes, a type no overload accepts, or an ambiguous null: TypeErrors naming the rule", async () => {
    const g = new FakeGateway();
    const c = await g.client();
    await expect(untyped(c, "receiveApplication")("a1", ON, 12)).rejects.toThrow(
      new TypeError("receiveApplication: no overload takes 3 arguments (it takes 6, 7)"),
    );
    await expect(untyped(c, "createApplication")()).rejects.toThrow(
      new TypeError("createApplication: no overload takes 0 arguments (it takes 1, 2)"),
    );
    await expect(untyped(c, "createApplication")(42)).rejects.toThrow(
      new TypeError("createApplication: argument 1 must be an object"),
    );
    await expect(untyped(c, "receiveApplication")("a1", ON, 12, "MONTH", 5, "1")).rejects.toThrow(TypeError);
    await expect(untyped(c, "receiveApplication")("a1", ON, 12, 7, "1", "1")).rejects.toThrow(
      new TypeError("receiveApplication: argument 4 must be a string"),
    );
    await expect(
      untyped(c, "approveApplication")("a1", ON, 12, "MONTH", "1000", "0.05", null, undefined, true),
    ).rejects.toThrow(
      new TypeError(
        "approveApplication: ambiguous call: argument 7 is null, where the overloads differ (Java would not compile it)",
      ),
    );
    await expect(
      untyped(c, "approveApplication")("a1", ON, 12, "MONTH", "1000", "0.05", undefined, undefined, true),
    ).rejects.toThrow(/argument 7 is undefined/);
    expect(g.seen).toEqual([]);
  });
});

describe("confirm, reject, abandon, lockAccountAndConfirm", () => {
  it("confirmApplication: test route PUT /test/applications/:id with an empty body (confirmedOn is not sent, as Java)", async () => {
    const g = new FakeGateway().on("PUT", "/test/applications/a1", { json: '{"applicationStatus":"CONFIRMED"}' });
    const c = await g.client();
    expect((await c.confirmApplication("a1", ON)).applicationStatus).toBe("CONFIRMED");
    expect([g.routes(), g.seen[0].body]).toEqual([["PUT /test/applications/a1"], ""]);
    await expect(c.confirmApplication("a1", anyArg(null))).rejects.toThrow(notNull("confirmedOn"));
    expect(await rejection((await g.client({ endpoint: "AP_PROD" })).confirmApplication("a1", ON))).toMatchObject({
      message: Messages.PROD_TEST_ROUTE,
    });
  });

  it("confirmApplication takes a Date in any year, as Java (confirmedOn is not sent); a non-Date or an invalid Date is a TypeError", async () => {
    for (const confirmedOn of [
      new Date("0000-06-01T00:00:00Z"),
      new Date("-000400-01-01T00:00:00Z"),
      new Date("+010000-01-01T00:00:00Z"),
    ]) {
      const g = new FakeGateway().on("PUT", "/test/applications/a1", { json: '{"applicationStatus":"CONFIRMED"}' });
      expect(
        (await (await g.client()).confirmApplication("a1", confirmedOn)).applicationStatus,
        confirmedOn.toISOString(),
      ).toBe("CONFIRMED");
      expect(g.routes()).toEqual(["PUT /test/applications/a1"]);
    }
    const g = new FakeGateway();
    const c = await g.client();
    await expect(c.confirmApplication("a1", anyArg(Date.UTC(2026, 0, 1)))).rejects.toThrow(
      new TypeError("confirmedOn must be a valid Date"),
    );
    await expect(c.confirmApplication("a1", new Date(Number.NaN))).rejects.toThrow(
      new TypeError("confirmedOn must be a valid Date"),
    );
    expect(g.seen).toEqual([]);
  });

  it("rejectApplication: REJECTED, the date, category and code (any code string); an unknown category is refused before the GET", async () => {
    const g = withApp('{"applicationId":"a1"}');
    const c = await g.client();
    await c.rejectApplication("a1", ON, "KYC", "SOME_FUTURE_CODE");
    expect(JSON.parse(written(g))).toMatchObject({
      applicationStatus: "REJECTED",
      details: {
        rejectedOn: "2026-03-04T05:06:07.008Z",
        rejectionCategory: "KYC",
        statusReasonCode: "SOME_FUTURE_CODE",
      },
    });
    const before = g.seen.length;
    await expect(c.rejectApplication("a1", ON, anyArg("NOT_A_CATEGORY"), "X")).rejects.toThrow(TypeError);
    await expect(c.rejectApplication("a1", ON, "KYC", anyArg(7))).rejects.toThrow(
      new TypeError("rejectionCode must be a string"),
    );
    await expect(c.rejectApplication("a1", ON, "KYC", anyArg(null))).rejects.toThrow(notNull("rejectionCode"));
    expect(g.seen.length).toBe(before);
  });

  it("abandonApplication: ABANDONED, the date and code (details created when the application had none); an unknown code is refused before the GET", async () => {
    const g = withApp('{"applicationId":"a1"}');
    const c = await g.client();
    await c.abandonApplication("a1", ON, "NOT_REACHABLE");
    expect(written(g)).toBe(
      '{"applicationId":"a1","applicationStatus":"ABANDONED","details":{"abandonedOn":"2026-03-04T05:06:07.008Z","approvedTerm":0,"offerTerm":0,"requestTerm":0,"statusReasonCode":"NOT_REACHABLE"},"version":0}',
    );
    await expect(c.abandonApplication("a1", ON, anyArg("GONE"))).rejects.toThrow(TypeError);
    await expect(c.abandonApplication("a1", anyArg(null), "NOT_REACHABLE")).rejects.toThrow(notNull("abandonedOn"));
    expect(g.seen).toHaveLength(2);
  });

  it("lockAccountAndConfirmApplication: test route PUT /test/accountlock/:applicationId with an empty body", async () => {
    const g = new FakeGateway().on("PUT", "/test/accountlock/a1", { json: '{"applicationId":"a1"}' });
    expect((await (await g.client()).lockAccountAndConfirmApplication("a1")).applicationId).toBe("a1");
    expect([g.routes(), g.seen[0].body]).toEqual([["PUT /test/accountlock/a1"], ""]);
    await expect((await g.client()).lockAccountAndConfirmApplication(anyArg(null))).rejects.toThrow(
      notNull("applicationId"),
    );
    expect(
      await rejection((await g.client({ endpoint: "NA_PROD" })).lockAccountAndConfirmApplication("a1")),
    ).toMatchObject({ message: Messages.PROD_TEST_ROUTE });
    expect(g.seen).toHaveLength(1);
  });

  it("the composite GET refuses an application holding an enum value the SDK does not know, before any write", async () => {
    const g = withApp('{"applicationId":"a1","applicationStatus":"SOMETHING_NEW"}');
    const e = await rejection((await g.client()).abandonApplication("a1", ON, "NOT_REACHABLE"));
    expect(e).toBeInstanceOf(LPGInvalidResponseError);
    expect(g.routes()).toEqual(["GET /v1.1/applications/a1"]);
  });
});
