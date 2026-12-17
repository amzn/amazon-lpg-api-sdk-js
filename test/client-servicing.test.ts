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
 * The client's account lock, credit approval, loan, repayment schedule and lender reporting methods
 * (src/client/client.ts) against the fake gateway (test/setup/fake-gateway.ts): routes, what each composite helper
 * reads and writes back, the overloads of createCreditApproval, createLoan and createRepaymentSchedule, and the
 * argument checks before any request.
 */
import { describe, expect, it } from "vitest";
import { LPGInvalidRequestError, LPGInvalidResponseError, Messages } from "../src/errors/errors.js";
import { LendingPartnerGatewayClient } from "../src/client/client.js";
import { Decimal } from "../src/model/decimal.js";
import { anyArg, notNull, rejection } from "./setup/assert.js";
import { FakeGateway, callAny as untyped } from "./setup/fake-gateway.js";

const ON = new Date("2026-03-04T05:06:07.008Z");
const last = (g: FakeGateway) => JSON.parse(g.lastPayload()) as Record<string, any>;

describe("account locks", () => {
  /** A lock read in `status` (each helper starts from a status other than the one it sets). */
  const LOCK = (status = "LOCKED") =>
    `{"accountLockId":"l1","accountLockStatus":"${status}","bankIdCode":"021000021","unlockReasonCode":"OLD","allowedUpdates":[],"version":2,"extra":"kept"}`;
  const lockGateway = (status?: string) =>
    new FakeGateway()
      .on("GET", "/v1.1/accountlock/l1", { json: LOCK(status) })
      .on("PUT", "/v1.1/accountlock/l1", { json: '{"accountLockId":"l1"}' });

  it("getAccountLock and updateAccountLock: GET and PUT /v1.1/accountlock/:id", async () => {
    const g = lockGateway();
    const c = await g.client();
    expect((await c.getAccountLock("l1")).allowedUpdates).toEqual([]);
    await c.updateAccountLock({ accountLockId: "l1", accountLockStatus: "PARTNER_CONFIRMED" });
    expect(g.routes()).toEqual(["GET /v1.1/accountlock/l1", "PUT /v1.1/accountlock/l1"]);
    expect(last(g)).toEqual({
      accountLockId: "l1",
      accountLockStatus: "PARTNER_CONFIRMED",
      allowedUpdates: [],
      version: 0,
    }); // Java initialises the list
    expect(await rejection(c.updateAccountLock({}))).toMatchObject({ message: Messages.INVALID_RESOURCE_ID });
  });

  it("the composite helpers read the lock and write it back with the change (members not modelled kept)", async () => {
    const cases: [string, unknown[], Record<string, unknown>, string?][] = [
      ["confirmAccountLock", ["l1"], { accountLockStatus: "PARTNER_CONFIRMED", allowedUpdates: [] }],
      [
        "removeAccountLock",
        ["l1", "PAID_OFF"],
        { accountLockStatus: "UNLOCKED", unlockReasonCode: "PAID_OFF", allowedUpdates: [] /* unchanged */ },
      ],
      [
        "unlockAccount",
        ["l1", "PAID_OFF"],
        { accountLockStatus: "UNLOCKED", unlockReasonCode: "PAID_OFF", allowedUpdates: ["UNLOCK"] },
      ],
      [
        "unlockAccount",
        ["l1"],
        { accountLockStatus: "UNLOCKED", unlockReasonCode: undefined, allowedUpdates: ["UNLOCK"] },
      ], // the old reason cleared, as Java sets null
      [
        "unlockAccount",
        ["l1", undefined],
        { accountLockStatus: "UNLOCKED", unlockReasonCode: undefined, allowedUpdates: ["UNLOCK"] },
      ],
      ["relockAccountLock", ["l1"], { accountLockStatus: "LOCKED", allowedUpdates: ["RELOCK"] }, "UNLOCKED"],
      [
        "relockAccount",
        ["l1", "6789", "026009593", "ROUTING_NUMBER"],
        {
          accountLockStatus: "LOCKED",
          allowedUpdates: ["RELOCK"],
          accountTail: "6789",
          bankIdCode: "026009593",
          bankIdCodeType: "ROUTING_NUMBER",
        },
        "UNLOCKED",
      ],
    ];
    for (const [method, args, change, from] of cases) {
      const g = lockGateway(from);
      await untyped(await g.client(), method)(...args);
      expect(g.routes(), method).toEqual(["GET /v1.1/accountlock/l1", "PUT /v1.1/accountlock/l1"]);
      expect(last(g), method).toEqual({
        accountLockId: "l1",
        bankIdCode: "021000021",
        unlockReasonCode: "OLD",
        version: 2,
        extra: "kept",
        ...change,
      });
    }
  });

  it("required arguments, and a bank ID code type the SDK does not know: refused before the GET", async () => {
    const g = lockGateway();
    const c = await g.client();
    await expect(c.confirmAccountLock(anyArg(null))).rejects.toThrow(notNull("accountLockId"));
    await expect(c.removeAccountLock("l1", anyArg(undefined))).rejects.toThrow(notNull("unlockReasonCode"));
    await expect(c.relockAccount("l1", anyArg(null), "c", "ROUTING_NUMBER")).rejects.toThrow(notNull("accountTail"));
    await expect(c.relockAccount("l1", "6789", "c", anyArg("SWIFT"))).rejects.toThrow(
      /^bankIdCodeType is "SWIFT", which is not one of the BankIdCodeType values/,
    );
    expect(await rejection(c.updateAccountLock(anyArg(null)))).toBeInstanceOf(LPGInvalidRequestError); // Java reads the ID first
    expect(g.seen).toEqual([]);
  });
});

describe("credit approvals", () => {
  const APP =
    '{"applicationId":"a1","partnerCode":"P1","productCode":"LOAN","marketplaceCountry":"US","applicationStatus":"APPROVED"}';
  const caGateway = () =>
    new FakeGateway()
      .on("GET", "/v1.1/applications/a1", { json: APP })
      .on("POST", "/v1.1/creditapprovals", { json: '{"creditApprovalId":"c1"}' });

  it("createCreditApproval(creditApproval) and getCreditApproval", async () => {
    const g = caGateway().on("GET", "/v1.1/creditapprovals/c1", {
      json: '{"creditApprovalId":"c1","details":{"apr":0.1}}',
    });
    const c = await g.client();
    expect(
      (await c.createCreditApproval({ applicationId: "a1", creditApprovalStatus: "ACTIVE" })).creditApprovalId,
    ).toBe("c1");
    expect(last(g)).toEqual({ applicationId: "a1", creditApprovalStatus: "ACTIVE", version: 0 });
    expect((await c.getCreditApproval("c1")).details?.apr?.toString()).toBe("0.1");
  });

  it("createCreditApproval with APR terms (7 arguments): reads the application, creates an ACTIVE one with its codes", async () => {
    const g = caGateway();
    await (await g.client()).createCreditApproval("a1", 12, "MONTH", "0.05", "1000", "USD", undefined);
    const g2 = caGateway();
    await (await g2.client()).createCreditApproval("a1", 12, "MONTH", "0.05", "1000", "USD", "9.5");
    expect(last(g2).details.processingFee).toBe(9.5);
    expect(g.routes()).toEqual(["GET /v1.1/applications/a1", "POST /v1.1/creditapprovals"]);
    expect(last(g)).toEqual({
      applicationId: "a1",
      creditApprovalStatus: "ACTIVE",
      marketplaceCountry: "US",
      partnerCode: "P1",
      productCode: "LOAN",
      version: 0,
      details: { term: 12, termUnit: "MONTH", apr: 0.05, amount: 1000, currency: "USD" },
    });
  });

  it("createCreditApproval with repayment-rate terms (8 arguments): the unit may be absent, the fee sent", async () => {
    const g = caGateway();
    await (await g.client()).createCreditApproval("a1", 6, undefined, "0.1", "20", Decimal.from("500"), "USD", 5n);
    expect(last(g).details).toEqual({
      term: 6,
      repaymentRate: 0.1,
      interest: 20,
      amount: 500,
      currency: "USD",
      processingFee: 5,
    });
  });

  it("checks before the GET: termUnit and currency required for APR terms, a decimal for the rate, the term an int", async () => {
    const g = caGateway();
    const c = await g.client();
    await expect(c.createCreditApproval("a1", 12, anyArg(null), "0.05", "1000", "USD", undefined)).rejects.toThrow(
      notNull("termUnit"),
    );
    await expect(c.createCreditApproval("a1", 12, "MONTH", "0.05", "1000", anyArg(null), undefined)).rejects.toThrow(
      notNull("currency"),
    );
    await expect(
      c.createCreditApproval("a1", 6, undefined, "0.1", "20", "500", anyArg(undefined), undefined),
    ).rejects.toThrow(notNull("currency"));
    await expect(c.createCreditApproval("a1", 1.5, "MONTH", "0.05", "1000", "USD", undefined)).rejects.toThrow(
      TypeError,
    );
    await expect(c.createCreditApproval(anyArg(null))).rejects.toThrow(notNull("creditApproval"));
    expect(g.seen).toEqual([]);
  });

  it("updateCreditApproval: PUT /v1.1/creditapprovals/:id; closeCreditApproval reads it and writes it back CLOSED (closedOn not sent)", async () => {
    const g = new FakeGateway()
      .on("GET", "/v1.1/creditapprovals/c1", {
        json: '{"creditApprovalId":"c1","creditApprovalStatus":"ACTIVE","details":{"term":3}}',
      })
      .on("PUT", "/v1.1/creditapprovals/c1", { json: '{"creditApprovalId":"c1","creditApprovalStatus":"CLOSED"}' });
    const c = await g.client();
    expect((await c.closeCreditApproval("c1", ON)).creditApprovalStatus).toBe("CLOSED");
    expect(last(g)).toEqual({
      creditApprovalId: "c1",
      creditApprovalStatus: "CLOSED",
      version: 0,
      details: { term: 3 },
    });
    await expect(c.closeCreditApproval("c1", anyArg(null))).rejects.toThrow(notNull("closedOn"));
    await expect(c.updateCreditApproval(anyArg(null))).rejects.toThrow(notNull("creditApproval"));
    expect(await rejection(c.updateCreditApproval({ creditApprovalId: "c/1" }))).toBeInstanceOf(LPGInvalidRequestError);
  });

  it("closeCreditApproval takes a Date in any year, as Java (closedOn is not sent); a non-Date or an invalid Date is a TypeError", async () => {
    for (const closedOn of [
      new Date("0000-06-01T00:00:00Z"),
      new Date("-000400-01-01T00:00:00Z"),
      new Date("+010000-01-01T00:00:00Z"),
    ]) {
      const g = new FakeGateway()
        .on("GET", "/v1.1/creditapprovals/c1", { json: '{"creditApprovalId":"c1","creditApprovalStatus":"ACTIVE"}' })
        .on("PUT", "/v1.1/creditapprovals/c1", { json: '{"creditApprovalId":"c1","creditApprovalStatus":"CLOSED"}' });
      expect(
        (await (await g.client()).closeCreditApproval("c1", closedOn)).creditApprovalStatus,
        closedOn.toISOString(),
      ).toBe("CLOSED");
      expect(g.routes()).toEqual(["GET /v1.1/creditapprovals/c1", "PUT /v1.1/creditapprovals/c1"]);
    }
    const g = new FakeGateway();
    const c = await g.client();
    await expect(c.closeCreditApproval("c1", anyArg(5))).rejects.toThrow(
      new TypeError("closedOn must be a valid Date"),
    );
    await expect(c.closeCreditApproval("c1", new Date(Number.NaN))).rejects.toThrow(
      new TypeError("closedOn must be a valid Date"),
    );
    expect(g.seen).toEqual([]);
  });
});

describe("loans", () => {
  const CA =
    '{"creditApprovalId":"c1","partnerCode":"P1","productCode":"LOAN","marketplaceCountry":"US","details":{"term":12,"termUnit":"MONTH","apr":0.05,"amount":1000,"currency":"USD"}}';

  it("createLoan(creditApprovalId, ...): reads the approval, creates an ACTIVE loan with its terms, zero totals, the full amount outstanding", async () => {
    const g = new FakeGateway()
      .on("GET", "/v1.1/creditapprovals/c1", { json: CA })
      .on("POST", "/v1.1/loans", { json: '{"loanId":"n1"}' });
    expect(
      (await (await g.client()).createLoan("c1", "25", ON, new Date("2027-03-04T00:00:00Z"), "idem-1")).loanId,
    ).toBe("n1");
    expect(g.routes()).toEqual(["GET /v1.1/creditapprovals/c1", "POST /v1.1/loans"]);
    expect(last(g)).toEqual({
      creditApprovalId: "c1",
      idempotencyKey: "idem-1",
      loanStatus: "ACTIVE",
      marketplaceCountry: "US",
      partnerCode: "P1",
      productCode: "LOAN",
      version: 0,
      details: {
        term: 12,
        termUnit: "MONTH",
        apr: 0.05,
        amount: 1000,
        outstandingPrincipalBalance: 1000,
        currency: "USD",
        processingFee: 25,
        createdOn: "2026-03-04T05:06:07.008Z",
        matureOn: "2027-03-04T00:00:00.000Z",
        totalPrincipalRepaid: 0,
        totalInterestRepaid: 0,
        totalFeeRepaid: 0, // the wire name of the model's totalFeesRepaid (as Java's LoanDto)
        pastDueAmount: 0,
      },
    });
  });

  it("from a repayment-rate approval: its rate and interest are copied", async () => {
    const RR =
      '{"creditApprovalId":"c1","details":{"term":6,"repaymentRate":0.1,"interest":20,"amount":500,"currency":"USD"}}';
    const g = new FakeGateway()
      .on("GET", "/v1.1/creditapprovals/c1", { json: RR })
      .on("POST", "/v1.1/loans", { json: "{}" });
    await (await g.client()).createLoan("c1", "1", ON, ON, "k");
    expect(last(g).details).toMatchObject({
      term: 6,
      repaymentRate: 0.1,
      interest: 20,
      amount: 500,
      outstandingPrincipalBalance: 500,
    });
    expect("apr" in last(g).details).toBe(false);
  });

  it("an approval without details still gives a loan (term 0); createLoan(loan), getLoan and updateLoan send the loan as given", async () => {
    const g = new FakeGateway()
      .on("GET", "/v1.1/creditapprovals/c1", { json: '{"creditApprovalId":"c1"}' })
      .on("POST", "/v1.1/loans", { json: "{}" })
      .on("GET", "/v1.1/loans/n1", { json: '{"loanId":"n1","loanStatus":"ACTIVE"}' })
      .on("PUT", "/v1.1/loans/n1", { json: '{"loanId":"n1"}' });
    const c = await g.client();
    await c.createLoan("c1", "0", ON, ON, "k");
    expect(last(g).details.term).toBe(0);
    await c.createLoan({ loanId: "n0", loanStatus: "ACTIVE" });
    expect(last(g)).toEqual({ loanId: "n0", loanStatus: "ACTIVE", version: 0 });
    expect((await c.getLoan("n1")).loanStatus).toBe("ACTIVE");
    await c.updateLoan({ loanId: "n1", loanStatus: "CLOSED" });
    expect(g.routes().slice(-2)).toEqual(["GET /v1.1/loans/n1", "PUT /v1.1/loans/n1"]);
  });

  it("closeLoan: reads the loan, writes it back CLOSED with details.closedOn (details created when absent)", async () => {
    const g = new FakeGateway()
      .on("GET", "/v1.1/loans/n1", { json: '{"loanId":"n1","loanStatus":"ACTIVE"}' })
      .on("PUT", "/v1.1/loans/n1", { json: "{}" });
    await (await g.client()).closeLoan("n1", ON);
    expect(last(g)).toEqual({
      loanId: "n1",
      loanStatus: "CLOSED",
      version: 0,
      details: { term: 0, closedOn: "2026-03-04T05:06:07.008Z" },
    });
    const withTerms = new FakeGateway()
      .on("GET", "/v1.1/loans/n1", { json: '{"loanId":"n1","details":{"term":12,"amount":100}}' })
      .on("PUT", "/v1.1/loans/n1", { json: "{}" });
    await (await withTerms.client()).closeLoan("n1", ON);
    expect(last(withTerms).details).toEqual({ term: 12, amount: 100, closedOn: "2026-03-04T05:06:07.008Z" }); // the terms read are kept
  });

  it("updateLoan, updateCreditApproval and updateRepaymentSchedule of an object without its ID: LPGInvalidRequestError, nothing sent", async () => {
    const g = new FakeGateway();
    const c = await g.client();
    for (const call of [
      () => c.updateLoan({}),
      () => c.updateCreditApproval({}),
      () => c.updateRepaymentSchedule({}),
    ]) {
      const e = await rejection(call());
      expect([e.constructor, e.message]).toEqual([LPGInvalidRequestError, Messages.INVALID_RESOURCE_ID]);
    }
    expect(g.seen).toEqual([]);
  });

  it("checks before any request: the fee a decimal, the dates and key required", async () => {
    const g = new FakeGateway();
    const c = await g.client();
    await expect(c.createLoan("c1", anyArg(null), ON, ON, "k")).rejects.toThrow(notNull("processingFee"));
    await expect(c.createLoan("c1", anyArg(0.5), ON, ON, "k")).rejects.toThrow(/never a JS number/);
    await expect(c.createLoan("c1", "1", new Date(Number.NaN), ON, "k")).rejects.toThrow(
      new TypeError("createdOn must be a valid Date"),
    );
    await expect(c.createLoan("c1", "1", ON, anyArg(null), "k")).rejects.toThrow(notNull("matureOn"));
    await expect(c.createLoan("c1", "1", ON, ON, anyArg(undefined))).rejects.toThrow(notNull("idempotencyKey"));
    await expect(c.closeLoan("n1", anyArg(null))).rejects.toThrow(notNull("closedOn"));
    await expect(c.updateLoan(anyArg(null))).rejects.toThrow(notNull("loan"));
    expect(g.seen).toEqual([]);
  });

  it("an approval holding an enum value the SDK does not know stops createLoan before the POST", async () => {
    const g = new FakeGateway().on("GET", "/v1.1/creditapprovals/c1", {
      json: '{"creditApprovalId":"c1","creditApprovalStatus":"FUTURE"}',
    });
    expect(await rejection((await g.client()).createLoan("c1", "1", ON, ON, "k"))).toBeInstanceOf(
      LPGInvalidResponseError,
    );
    expect(g.routes()).toEqual(["GET /v1.1/creditapprovals/c1"]);
  });
});

describe("repayment schedules", () => {
  const REPAYMENTS = [{ dueOn: new Date("2026-04-01T00:00:00Z"), principalDueAmount: Decimal.from("100") }];

  it("createRepaymentSchedule(loanId, createdOn, repayments): reads the loan, creates the schedule with its codes", async () => {
    const g = new FakeGateway()
      .on("GET", "/v1.1/loans/n1", {
        json: '{"loanId":"n1","partnerCode":"P1","productCode":"LOAN","marketplaceCountry":"US"}',
      })
      .on("POST", "/v1.1/repaymentschedules", { json: '{"repaymentScheduleId":"r1"}' });
    expect((await (await g.client()).createRepaymentSchedule("n1", ON, REPAYMENTS)).repaymentScheduleId).toBe("r1");
    expect(g.routes()).toEqual(["GET /v1.1/loans/n1", "POST /v1.1/repaymentschedules"]);
    expect(last(g)).toMatchObject({
      loanId: "n1",
      partnerCode: "P1",
      productCode: "LOAN",
      marketplaceCountry: "US",
      details: { createdOn: "2026-03-04T05:06:07.008Z", repayments: [{ dueOn: "2026-04-01T00:00:00.000Z" }] },
    });
  });

  it("the repayments are checked before the GET; a list is required (an array, as Java's List)", async () => {
    const g = new FakeGateway();
    const c = await g.client();
    await expect(c.createRepaymentSchedule("n1", ON, anyArg([{ dueOn: "not a date" }]))).rejects.toThrow(TypeError);
    await expect(c.createRepaymentSchedule("n1", ON, anyArg(null))).rejects.toThrow(notNull("repayments"));
    await expect(untyped(c, "createRepaymentSchedule")("n1", ON, "not a list")).rejects.toThrow(
      new TypeError("createRepaymentSchedule: argument 3 must be an array"),
    );
    expect(g.seen).toEqual([]);
  });

  it("createRepaymentSchedule(schedule), update, get; getLoanRepaymentDetail; getRepaymentCalculationMetadata", async () => {
    const g = new FakeGateway()
      .on("POST", "/v1.1/repaymentschedules", { json: "{}" })
      .on("PUT", "/v1.1/repaymentschedules/r1", { json: "{}" })
      .on("GET", "/v1.1/repaymentschedules/r1", { json: '{"repaymentScheduleId":"r1"}' })
      .on("GET", "/v1.1/loanrepaymentdetail/n1", { json: '{"loanId":"n1","repayments":[{"amount":10.5}]}' })
      .on("GET", "/v1.1/creditapprovals/c1/repaymentCalculationMetadata", {
        json: '{"creditApprovalId":"c1","referenceTime":1767225600000,"pointInTime":{"netPayable":{"amount":99.99,"currencyCode":"USD"}}}',
      });
    const c = await g.client();
    await c.createRepaymentSchedule({ loanId: "n1", details: { repayments: [] } });
    await c.updateRepaymentSchedule({ repaymentScheduleId: "r1" });
    expect((await c.getRepaymentSchedule("r1")).repaymentScheduleId).toBe("r1");
    expect((await c.getLoanRepaymentDetail("n1")).repayments?.[0].amount?.toString()).toBe("10.5");
    const m = await c.getRepaymentCalculationMetadata("c1");
    expect([m.referenceTime, m.pointInTime?.netPayable?.amount?.toString()]).toEqual([1767225600000n, "99.99"]);
    expect(g.routes()).toEqual([
      "POST /v1.1/repaymentschedules",
      "PUT /v1.1/repaymentschedules/r1",
      "GET /v1.1/repaymentschedules/r1",
      "GET /v1.1/loanrepaymentdetail/n1",
      "GET /v1.1/creditapprovals/c1/repaymentCalculationMetadata",
    ]);
    await expect(c.updateRepaymentSchedule(anyArg(null))).rejects.toThrow(notNull("repaymentSchedule"));
    await expect(c.createRepaymentSchedule(anyArg(null))).rejects.toThrow(notNull("repaymentSchedule"));
  });
});

describe("lender reporting", () => {
  it("create: POST the request as given; get: GET by ID", async () => {
    const g = new FakeGateway()
      .on("POST", "/v1.1/portfoliodata", { json: '{"lenderPortfolioDataId":"p1"}' })
      .on("GET", "/v1.1/portfoliodata/p1", { json: '{"lenderPortfolioDataId":"p1"}' })
      .on("POST", "/v1.1/creditapprovaldata", { json: '{"lenderCreditApprovalDataId":"d1"}' })
      .on("GET", "/v1.1/creditapprovaldata/d1", { json: '{"lenderCreditApprovalDataId":"d1"}' })
      .on("POST", "/v1.1/loandata", { json: '{"lenderLoanDataId":"e1"}' })
      .on("GET", "/v1.1/loandata/e1", { json: '{"lenderLoanDataId":"e1"}' });
    const c = await g.client();
    expect((await c.createLenderPortfolioData({})).lenderPortfolioDataId).toBe("p1");
    expect((await c.getLenderPortfolioData("p1")).lenderPortfolioDataId).toBe("p1");
    expect((await c.createLenderCreditApprovalData({ creditApprovalId: "c1" })).lenderCreditApprovalDataId).toBe("d1");
    expect(last(g)).toEqual({ creditApprovalId: "c1" });
    expect((await c.getLenderCreditApprovalData("d1")).lenderCreditApprovalDataId).toBe("d1");
    expect((await c.createLenderLoanData({ loanId: "n1" })).lenderLoanDataId).toBe("e1");
    expect((await c.getLenderLoanData("e1")).lenderLoanDataId).toBe("e1");
    expect(g.routes()).toEqual([
      "POST /v1.1/portfoliodata",
      "GET /v1.1/portfoliodata/p1",
      "POST /v1.1/creditapprovaldata",
      "GET /v1.1/creditapprovaldata/d1",
      "POST /v1.1/loandata",
      "GET /v1.1/loandata/e1",
    ]);
  });

  it("null requests and IDs: Java's non-null message, nothing sent", async () => {
    const g = new FakeGateway();
    const c = await g.client();
    await expect(c.createLenderPortfolioData(anyArg(null))).rejects.toThrow(
      notNull("createLenderPortfolioDataRequest"),
    );
    await expect(c.createLenderCreditApprovalData(anyArg(null))).rejects.toThrow(
      notNull("createLenderCreditApprovalDataRequest"),
    );
    await expect(c.createLenderLoanData(anyArg(null))).rejects.toThrow(notNull("createLenderLoanDataRequest"));
    await expect(c.getLenderLoanData(anyArg(null))).rejects.toThrow(notNull("lenderLoanDataId"));
    expect(g.seen).toEqual([]);
  });
});

describe("the whole API", () => {
  it("has the 46 method names of Java's LendingPartnerGatewayClient interface, and no others", () => {
    const names = Object.getOwnPropertyNames(LendingPartnerGatewayClient.prototype).filter((n) => n !== "constructor");
    expect(names.sort()).toEqual([
      "abandonApplication",
      "approveApplication",
      "approveApplicationWithPendingSellerAction",
      "closeCreditApproval",
      "closeLoan",
      "confirmAccountLock",
      "confirmApplication",
      "createApplication",
      "createCreditApproval",
      "createLenderCreditApprovalData",
      "createLenderLoanData",
      "createLenderPortfolioData",
      "createLoan",
      "createOffer",
      "createOfferAsync",
      "createRepaymentSchedule",
      "generatePerformanceDataAuthToken",
      "getAccountLock",
      "getApplication",
      "getCreditApproval",
      "getLenderCreditApprovalData",
      "getLenderLoanData",
      "getLenderPortfolioData",
      "getLoan",
      "getLoanRepaymentDetail",
      "getOffer",
      "getRedirectUrl",
      "getRepaymentCalculationMetadata",
      "getRepaymentSchedule",
      "getVerificationKey",
      "initialize",
      "inquireOffer",
      "lockAccountAndConfirmApplication",
      "receiveApplication",
      "rejectApplication",
      "relockAccount",
      "relockAccountLock",
      "removeAccountLock",
      "unlockAccount",
      "updateAccountLock",
      "updateApplication",
      "updateCreditApproval",
      "updateLoan",
      "updateRepaymentSchedule",
      "verifyBankAccount",
      "verifyWithLockAndConfirm",
    ]);
  });
});
