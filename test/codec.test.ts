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
 * The wire codec (src/wire/codec.ts) on the inputs the Java vectors (model-json.test.ts) do not reach: wrong types on
 * writes, Java's lenient reads, the enum checks, and the members the SDK does not model. Java behaviour is cited per
 * test. "case: <id>" names a recorded Java case where a port may differ from Java; each is listed, with Java's
 * behaviour and the TS decision, in test/vectors/codec.json `excluded` (checked at the end).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { LPGInvalidResponseError } from "../src/errors/errors.js";
import * as E from "../src/model/enums.js";
import { Decimal } from "../src/model/decimal.js";
import { brand } from "../src/util/brand.js";
import { JsonNumber, parseJson, stringifyJson, type JsonObject } from "../src/wire/json.js";
import {
  checkModel,
  decode,
  encode,
  formatDate,
  isModelObject,
  parseDate,
  requireKnownEnumArgument,
  requireKnownEnums,
  toDecimal,
  toInt,
  unknownFields,
} from "../src/wire/codec.js";
import type { SchemaName } from "../src/wire/schema.js";

const write = (model: object, name: SchemaName = "Loan") => stringifyJson(encode(model, name));
const read = (body: string, name: SchemaName = "Loan") => decode(parseJson(body), name);
const invalid = (path: string) => new LPGInvalidResponseError(`Invalid response: unexpected value for ${path}`);
const vectors = <T>(file: string) => JSON.parse(readFileSync(join(import.meta.dirname, "vectors", file), "utf8")) as T;

describe("encode: a value of the wrong type is a TypeError before anything is sent (javac's check, at run time)", () => {
  it.each([
    ["Loan.loanId must be a string", { loanId: 7 }],
    [
      "Loan.details.amount must be a Decimal, a decimal string or a bigint (never a JS number)",
      { details: { amount: 12.5 } },
    ],
    [
      "Loan.details.amount must be a Decimal, a decimal string or a bigint: Not a decimal number",
      { details: { amount: "abc" } },
    ],
    ["Loan.details.amount must be a Decimal, a decimal string or a bigint, not boolean", { details: { amount: true } }],
    ["Loan.details.term must be a 32-bit integer", { details: { term: 1.5 } }],
    ["Loan.details.term must be a 32-bit integer", { details: { term: 2 ** 31 } }],
    ["Loan.details.pastDuePeriod must be a 32-bit integer", { details: { pastDuePeriod: "3" } }],
    ["Loan.version must be a bigint, a safe integer or an integer string (64-bit)", { version: 2 ** 53 }],
    ["Loan.version must be a bigint, a safe integer or an integer string (64-bit)", { version: "1.5" }],
    ["Loan.version must be a bigint, a safe integer or an integer string (64-bit)", { version: "1".repeat(21) }],
    ["Loan.version is out of the 64-bit range", { version: 2n ** 63n }],
    ["Loan.version is out of the 64-bit range", { version: "-9223372036854775809" }],
    ["Loan.details.automatedRepaymentsEnabled must be a boolean", { details: { automatedRepaymentsEnabled: "true" } }],
    ["Loan.details.createdOn must be a valid Date", { details: { createdOn: "2026-01-01" } }],
    ["Loan.details.createdOn must be a valid Date", { details: { createdOn: new Date(NaN) } }],
    [
      "Loan.details.createdOn must be a Date in the years 0001 to 9999",
      { details: { createdOn: new Date("+010000-01-01T00:00:00Z") } },
    ],
    [
      "Loan.details.createdOn must be a Date in the years 0001 to 9999",
      { details: { createdOn: new Date("0000-12-31T23:59:59Z") } },
    ],
    ["Loan.details must be an object", { details: [] }],
  ])("%s", (message, model) => {
    expect(() => encode(model, "Loan")).toThrow(new TypeError(message));
  });

  it("toDecimal keeps Decimal's refusal as the cause, and lets anything that is not a refusal through", () => {
    const e = (() => {
      try {
        return toDecimal("1e2147483648", "x");
      } catch (err) {
        return err as TypeError;
      }
    })() as TypeError;
    expect(e.message).toMatch(/^x must be a Decimal, a decimal string or a bigint: /);
    expect(e.cause).toBeInstanceOf(TypeError);
    // A Decimal of another package copy whose text conversion fails on the second call: a fault, not a refusal.
    const fault = new RangeError("broken copy");
    let calls = 0;
    const text = () => {
      if (++calls > 2) throw fault;
      return "1";
    };
    const fn = () => "";
    // (toDecimal's and Decimal.from's instanceof read its text once each; Decimal.from then reads it again.)
    const foreign = {
      [brand("Decimal")]: true,
      toString: text,
      toJSON: fn,
      equals: fn,
      compareTo: fn,
      [Symbol.toPrimitive]: text,
    };
    expect(() => toDecimal(foreign, "x")).toThrow(fault);
  });

  it("primitives get Java's defaults; a Java long is a bigint, a safe integer or an integer string; decimals exact", () => {
    expect(write({ details: {} })).toBe('{"details":{"term":0},"version":0}');
    expect(write({}, "VerificationResultDto")).toBe('{"isMatch":false}');
    expect(write({ referenceTime: 9007199254740993n }, "RepaymentCalculationMetadata")).toBe(
      '{"referenceTime":9007199254740993}',
    );
    expect(write({ version: -12, details: { amount: "12.50" } })).toBe(
      '{"details":{"amount":12.50,"term":0},"version":-12}',
    );
    expect(write({ version: "9223372036854775807", details: { amount: 5n } })).toBe(
      '{"details":{"amount":5,"term":0},"version":9223372036854775807}',
    );
    expect(
      write({ details: { term: 2147483647, amount: Decimal.from("1E+3"), automatedRepaymentsEnabled: false } }),
    ).toBe('{"details":{"amount":1E+3,"automatedRepaymentsEnabled":false,"term":2147483647},"version":0}');
    expect(toInt(-(2 ** 31), "x")).toBe(-(2 ** 31));
  });

  it("dates: UTC with milliseconds, years 0001-9999, proleptic Gregorian (README D-calendar; Java writes the Julian date)", () => {
    expect(formatDate(new Date("0001-01-01T00:00:00Z"))).toBe("0001-01-01T00:00:00.000Z");
    expect(formatDate(new Date(Date.UTC(9999, 11, 31, 23, 59, 59, 999)))).toBe("9999-12-31T23:59:59.999Z");
    expect(() => formatDate(1)).toThrow(new TypeError("date must be a valid Date"));
  });

  it("lists: an empty-list-default member is sent as []; a non-array or a null element is refused (README)", () => {
    expect(write({}, "AccountLock")).toBe('{"allowedUpdates":[],"version":0}');
    expect(write({ details: { repayments: undefined } }, "RepaymentSchedule")).toBe('{"details":{},"version":0}');
    expect(() => encode({ allowedUpdates: "UNLOCK" }, "AccountLock")).toThrow(
      new TypeError("AccountLock.allowedUpdates must be an array"),
    );
    // Java drops a null repayment silently (and throws for allowedUpdates); TS refuses both.
    expect(() => encode({ details: { repayments: [{}, null] } }, "RepaymentSchedule")).toThrow(
      new TypeError("RepaymentSchedule.details.repayments[1] must not be null"),
    );
    // A hole (sparse array), which Array.prototype.map would skip:
    // eslint-disable-next-line no-sparse-arrays -- the hole is the input under test
    expect(() => encode({ allowedUpdates: ["UNLOCK", , "RELOCK"] }, "AccountLock")).toThrow(
      new TypeError("AccountLock.allowedUpdates[1] must not be null"),
    );
  });

  it("a CreateOfferAsyncRequest without offerType, details or details.termUnit is written as given, as Java's LPGRequestHandler sends the DTO", () => {
    // Java SDK 1.0.0: LPGRequestHandler.makeRequest with a CreateOfferAsyncRequestDto holding only merchantId sends
    // {"merchantId":"m1"}, and with offerType NEW and empty details {"details":{"term":0},"offerType":"NEW"}; the
    // mapper for this request copies the fields as they are and checks none. Java's client throws a
    // NullPointerException first (DefaultLendingPartnerGatewayClient.createOfferAsync); the codec, like Java's
    // LPGRequestHandler, does not check.
    expect(write({ merchantId: "m1" }, "CreateOfferAsyncRequest")).toBe('{"merchantId":"m1"}');
    expect(write({ offerType: "NEW" }, "CreateOfferAsyncRequest")).toBe('{"offerType":"NEW"}');
    // The same bytes as Java:
    expect(write({ offerType: "NEW", details: { termUnit: null } }, "CreateOfferAsyncRequest")).toBe(
      '{"details":{"term":0},"offerType":"NEW"}',
    );
  });

  it("a read model is refused on the way back only where Java could not send it right: an unknown enum, a year outside 0001-9999", () => {
    expect(() => write(read('{"loanStatus":"PAUSED"}'))).toThrow("which is not one of the LoanStatus values");
    expect(() => write(read('{"details":{"createdOn":"0000-06-01"}}'))).toThrow(
      new TypeError("Loan.details.createdOn must be a Date in the years 0001 to 9999"),
    );
  });

  it("Repayment.lastUpdatedOn is sent (case: models/dropped/repayment-lastUpdatedOn-out)", () => {
    expect(
      write({ details: { repayments: [{ lastUpdatedOn: new Date("2026-10-01T12:00:01Z") }] } }, "RepaymentSchedule"),
    ).toBe('{"details":{"repayments":[{"lastUpdatedOn":"2026-10-01T12:00:01.000Z"}]},"version":0}');
  });

  it("maps: string values in the caller's order, null and undefined left out (as Java writes a Map); anything else refused", () => {
    // The Java SDK 1.0.0 (google-http-client 1.47.1, and 1.19) writes {"b":"2","a":null,"c":"3"} as
    // {"offerDataset":{"b":"2","c":"3"},...}.
    expect(write({ offerDataset: { b: "2", a: null, c: "3", d: undefined } }, "Offer")).toBe(
      '{"offerDataset":{"b":"2","c":"3"},"version":0}',
    );
    class Dataset {
      get k() {
        return "v";
      }
    }
    for (const v of [["x"], "x", new Map([["k", "v"]]), new Date(0), Decimal.from("1"), new Dataset()]) {
      expect(() => encode({ offerDataset: v }, "Offer"), String(v)).toThrow(
        new TypeError("Offer.offerDataset must be an object of strings"),
      );
    }
    expect(write({ offerDataset: Object.assign(Object.create(null), { a: "1" }) }, "Offer")).toBe(
      '{"offerDataset":{"a":"1"},"version":0}',
    );
    expect(() => encode({ offerDataset: { n: 1 } }, "Offer")).toThrow(
      new TypeError("Offer.offerDataset.n must be a string"),
    );
    expect(() => encode({ offerDataset: { "n\n": 1 } }, "Offer")).toThrow(
      new TypeError("Offer.offerDataset.n\\u000a must be a string"),
    );
    // A key named __proto__ is an own member, both ways, never a prototype.
    const proto = JSON.parse('{"__proto__":"p"}') as Record<string, string>;
    expect(write({ offerDataset: proto }, "Offer")).toBe('{"offerDataset":{"__proto__":"p"},"version":0}');
    const read1 = read('{"offerDataset":{"__proto__":"p"}}', "Offer").offerDataset as object;
    expect(Object.getPrototypeOf(read1)).toBe(Object.prototype);
    expect(Object.keys(read1)).toEqual(["__proto__"]);
  });
});

describe("checkModel: what javac checks for a model argument", () => {
  it("accepts a plain or class-instance object; refuses arrays, Dates, Maps, Decimals and JSON numbers", () => {
    class MyLoan {
      loanId = "l";
    }
    expect(checkModel(new MyLoan(), "Loan")).toBeInstanceOf(MyLoan);
    expect(isModelObject(Object.create(null))).toBe(true);
    for (const v of [[], new Date(), new Map(), Decimal.from("1"), new JsonNumber("1"), null, "x"]) {
      expect(isModelObject(v), String(v)).toBe(false);
    }
    expect(() => checkModel("x", "Loan", "loan")).toThrow(new TypeError("loan must be an object"));
  });

  it("refuses a decoded model of another type, and a member the type does not have (unless it is undefined)", () => {
    expect(() => encode(read('{"offerId":"o"}', "Offer"), "Loan")).toThrow(
      new TypeError("Loan must be of type Loan, not Offer"),
    );
    // Nested too, as javac refuses a CreditApprovalDetails for a LoanDetails; a copy passes.
    const details = read('{"details":{"term":12}}', "CreditApproval").details as object;
    expect(() => encode({ details }, "Loan")).toThrow(
      new TypeError("Loan.details must be of type LoanDetails, not CreditApprovalDetails"),
    );
    expect(write({ details: { ...details } })).toBe('{"details":{"term":12},"version":0}');
    expect(write(read('{"loanId":"l"}'))).toBe('{"loanId":"l","version":0}');
    expect(() => encode({ loanID: "l" }, "Loan")).toThrow(
      new TypeError('Loan must be of type Loan: Loan has no member "loanID"'),
    );
    expect(write({ loanID: undefined })).toBe('{"version":0}');
  });
});

describe("enum members on writes: only values the SDK knows (Java's type is the enum)", () => {
  it("refuses an unknown value with the Java type and the known values; lists are checked element by element", () => {
    expect(() => encode({ loanStatus: "PAUSED" }, "Loan")).toThrow(
      new TypeError(
        `Loan.loanStatus is "PAUSED", which is not one of the LoanStatus values this SDK knows (ACTIVE, OVERDUE, CLOSED, COLLECTIONS); Java's type is the enum LoanStatus`,
      ),
    );
    expect(() => encode({ allowedUpdates: ["UNLOCK", "LOCK"] }, "AccountLock")).toThrow(
      'AccountLock.allowedUpdates[1] is "LOCK", which is not one of the AccountLockAllowedUpdates values',
    );
    expect(() => encode({ offerType: "NEW", details: { termUnit: "YEAR" } }, "CreateOfferAsyncRequest")).toThrow(
      "not one of the TermUnit values",
    );
    // termUnit is a Java String on loans (an enum only on CreateOfferAsyncRequest), so it is not checked here.
    expect(write({ loanStatus: "ACTIVE", details: { termUnit: "FORTNIGHT" } })).toBe(
      '{"details":{"term":0,"termUnit":"FORTNIGHT"},"loanStatus":"ACTIVE","version":0}',
    );
  });

  it("every member Java types as an enum accepts exactly its Java enum's values (from the Java model classes)", () => {
    const models = vectors<{ models: Record<string, [string, string, boolean][]> }>("schema.json").models;
    const java = vectors<{ enums: Record<string, { wire: string[] }> }>("enums.json").enums;
    /** TS-only values: ApplicationStatus AUTHORIZED, which the Lending Partner Gateway (LPG) has and Java lacks. */
    const tsOnly: Record<string, string[]> = { ApplicationStatus: ["AUTHORIZED"] };
    const everyValue = new Set(Object.values(java).flatMap((e) => e.wire));
    // statusReasonCode: an interface in Java (checked by status on reads); verificationType: the SDK builds it.
    const skip = new Set(["ApplicationStatusCode", "VerificationType"]);
    const members = new Map<string, string>();
    for (const fields of Object.values(models)) {
      for (const [f, t, isEnum] of fields) {
        const type = t.replace(/^List<(.+)>$/, "$1");
        if (!isEnum || skip.has(type)) continue;
        expect(members.get(f) ?? type, `${f} has one Java enum type`).toBe(type);
        members.set(f, type);
      }
    }
    expect(members.size).toBe(12);
    for (const [member, type] of members) {
      const own = new Set([...java[type]!.wire, ...(tsOnly[type] ?? [])]);
      expect([...(E as unknown as Record<string, readonly string[]>)[type]!].sort(), type).toEqual([...own].sort());
      for (const v of own) requireKnownEnumArgument(member, v, member);
      for (const v of [...everyValue].filter((x) => !own.has(x))) {
        expect(() => requireKnownEnumArgument(member, v, member), `${member} ${v}`).toThrow(
          `which is not one of the ${type} values`,
        );
      }
    }
    requireKnownEnumArgument("statusReasonCode", "ANYTHING", "x");
    expect(() => requireKnownEnumArgument("loanstatus", "ACTIVE", "x")).toThrow(
      new Error("No enum table for member loanstatus"),
    );
    expect(() => requireKnownEnumArgument("toString", "ACTIVE", "x")).toThrow(
      new Error("No enum table for member toString"),
    );
  });

  it("requireKnownEnumArgument: the abandon code, a non-string, and a long value shortened and escaped", () => {
    expect(() => requireKnownEnumArgument("abandonCode", "GONE", "abandonCode")).toThrow(
      'abandonCode is "GONE", which is not one of the ApplicationAbandonCode values',
    );
    requireKnownEnumArgument("abandonCode", "OTHERS", "x");
    expect(() => requireKnownEnumArgument("loanStatus", 7, "status")).toThrow(
      "status is number, which is not one of the LoanStatus values",
    );
    expect(() => requireKnownEnumArgument("loanStatus", `${"x".repeat(100)}\n`, "s")).toThrow(
      `s is "${"x".repeat(100)}...", which`,
    );
    expect(() => requireKnownEnumArgument("loanStatus", "a\nb", "s")).toThrow('s is "a\\u000ab", which');
    // Never half a surrogate pair: the emoji at 100 is left out whole.
    expect(() => requireKnownEnumArgument("loanStatus", `${"x".repeat(99)}\u{1F600}y`, "s")).toThrow(
      `s is "${"x".repeat(99)}...", which`,
    );
  });
});

describe("decode: Java's lenient reads", () => {
  it("JSON null is an empty object (Java's parser gives an empty DTO); anything else that is not an object is refused", () => {
    expect(decode(null, "Loan")).toEqual({ version: 0n });
    expect(() => decode([], "Loan")).toThrow(invalid("Loan"));
  });

  it("a value of the wrong JSON type is an LPGInvalidResponseError naming the wire path (escaped), never the value", () => {
    expect(() => read('{"loanId":7}')).toThrow(invalid("Loan.loanId"));
    // case: models/parse/string-into-decimal
    expect(() => read('{"details":{"amount":"12.50"}}')).toThrow(invalid("Loan.details.amount"));
    // Valid JSON that BigDecimal cannot hold: Java throws NumberFormatException.
    expect(() => read('{"details":{"amount":1e2147483648}}')).toThrow(invalid("Loan.details.amount"));
    expect(() => read('{"details":{"totalFeeRepaid":true}}')).toThrow(invalid("Loan.details.totalFeeRepaid"));
    expect(() => read('{"details":[]}')).toThrow(invalid("Loan.details"));
    expect(() => read('{"details":{"createdOn":1}}')).toThrow(invalid("Loan.details.createdOn"));
    expect(() => read('{"allowedUpdates":"UNLOCK"}', "AccountLock")).toThrow(invalid("AccountLock.allowedUpdates"));
    expect(() => read('{"offerDataset":[]}', "Offer")).toThrow(invalid("Offer.offerDataset"));
    expect(() => read('{"offerDataset":{"k\\n":1}}', "Offer")).toThrow(invalid("Offer.offerDataset.k\\u000a"));
    expect(() => read(`{"offerDataset":{"${"k".repeat(200)}":1}}`, "Offer")).toThrow(
      invalid(`Offer.offerDataset.${"k".repeat(100)}...`),
    );
    expect(() => read('{"details":{"automatedRepaymentsEnabled":1}}')).toThrow(
      invalid("Loan.details.automatedRepaymentsEnabled"),
    );
  });

  it("nulls are read as absent (list elements as undefined slots), a primitive's as its default (README D-null; case: models/null-absent-default/response-null-primitive)", () => {
    expect(read('{"version":null,"loanId":null,"details":null}')).toEqual({ version: 0n });
    expect(read('{"allowedUpdates":null,"version":7}', "AccountLock")).toEqual({ allowedUpdates: [], version: 7n });
    // A null list element is an undefined slot (Java reads an empty Repayment, or "" for an enum, which it refuses):
    // writing it back is refused, so a read-modify-write never sends the list with an element left out (Java SDK 1.0.0:
    // confirmAccountLock on allowedUpdates ["UNLOCK",null] fails on the GET and sends no PUT).
    const schedule = read('{"details":{"repayments":[null,{"repaymentStatus":"PAID"}]}}', "RepaymentSchedule");
    expect(schedule.details).toEqual({ repayments: [undefined, { repaymentStatus: "PAID" }] });
    expect(() => write(schedule, "RepaymentSchedule")).toThrow(
      new TypeError("RepaymentSchedule.details.repayments[0] must not be null"),
    );
    expect(read('{"allowedUpdates":["UNLOCK",null]}', "AccountLock").allowedUpdates).toEqual(["UNLOCK", undefined]);
    expect(() => read('{"allowedUpdates":[null,7]}', "AccountLock")).toThrow(invalid("AccountLock.allowedUpdates[1]"));
    expect(read('{"details":{"repayments":null}}', "RepaymentSchedule").details).toEqual({});
    expect(read("{}", "VerificationResultDto")).toEqual({ isMatch: false });
    expect(read('{"offerDataset":{"a":null,"b":"x"}}', "Offer").offerDataset).toEqual({ b: "x" });
  });

  it.each([
    ['"007"', 7],
    ['"+12"', 12],
    ['"-2147483648"', -2147483648],
    ['"١٢"', 12], // Integer.valueOf: any Unicode decimal digit (Arabic-Indic)
    ['"７"', 7], // fullwidth
    ["7.9", 7], // (int) d: truncated toward zero
    ["-7.9", -7],
    ["1e2", 100],
    ["2147483647", 2147483647],
    ["-2147483647.9e0", -2147483647],
  ])("primitive int from %s is %d (google-http-client + Jackson)", (json, value) => {
    expect(read(`{"details":{"term":${json}}}`).details).toEqual({ term: value });
  });

  it.each([
    '"7.9"',
    '" 12"',
    '""',
    '"-"',
    '"+"',
    '"1e2"',
    '"٠x"',
    "2147483648",
    "-2147483649",
    "3e9",
    "-2147483648.5",
    '"2147483648"',
    '"-2147483649"',
    '"99999999999"',
  ])("primitive int from %s is refused, as Integer.valueOf or the range check refuses it", (json) => {
    expect(() => read(`{"details":{"term":${json}}}`)).toThrow(invalid("Loan.details.term"));
  });

  it("longs exact to 2^63-1, fractions truncated, and (long) of a double at 2^63 is Long.MAX_VALUE", () => {
    expect(read('{"version":-9223372036854775808}').version).toBe(-(2n ** 63n));
    expect(read('{"version":"-9223372036854775808"}').version).toBe(-(2n ** 63n));
    // case: models/parse/version-as-string
    expect(read('{"version":"9223372036854775807"}').version).toBe(2n ** 63n - 1n);
    expect(read('{"version":7.5}').version).toBe(7n); // case: models/parse/version-fraction
    expect(read('{"version":9.223372036854775807E18}').version).toBe(2n ** 63n - 1n);
    expect(() => read('{"version":9223372036854775808}')).toThrow(invalid("Loan.version"));
    expect(() => read('{"version":"9223372036854775808"}')).toThrow(invalid("Loan.version"));
    expect(() => read(`{"version":1${"0".repeat(400)}}`)).toThrow(invalid("Loan.version"));
    expect(() => read('{"version":1e19}')).toThrow(invalid("Loan.version"));
  });

  it("an integer longer than any 64-bit value is refused before BigInt sees it (BigInt is quadratic in the digits)", () => {
    const big = vi.spyOn(globalThis, "BigInt");
    try {
      read('{"version":7}');
      expect(big).toHaveBeenCalled(); // the spy sees the codec's calls
      const digits = "1".repeat(10_000);
      expect(() => read(`{"version":${digits}}`)).toThrow(invalid("Loan.version"));
      expect(() => encode({ version: digits }, "Loan")).toThrow(TypeError);
      expect(big.mock.calls.some(([v]) => String(v).length > 20)).toBe(false);
    } finally {
      big.mockRestore();
    }
  });

  it("boxed Integer and Long refuse strings (google-http-client: a JSON string number needs @JsonString)", () => {
    expect(read('{"details":{"pastDuePeriod":3}}').details).toEqual({ term: 0, pastDuePeriod: 3 });
    expect(() => read('{"details":{"pastDuePeriod":"3"}}')).toThrow(invalid("Loan.details.pastDuePeriod"));
    expect(read('{"referenceTime":9007199254740993}', "RepaymentCalculationMetadata").referenceTime).toBe(
      9007199254740993n,
    );
    expect(() => read('{"referenceTime":"1"}', "RepaymentCalculationMetadata")).toThrow(
      invalid("RepaymentCalculationMetadata.referenceTime"),
    );
  });

  it("booleans: a string is Boolean.valueOf, true only for any case of 'true' (case: models/renames/isMatch-string-true)", () => {
    expect(read('{"details":{"automatedRepaymentsEnabled":"TRUE"}}').details).toMatchObject({
      automatedRepaymentsEnabled: true,
    });
    expect(read('{"details":{"automatedRepaymentsEnabled":"yes"}}').details).toMatchObject({
      automatedRepaymentsEnabled: false,
    });
    expect(read('{"isMatch":"True"}', "VerificationResultDto")).toEqual({ isMatch: true });
  });

  it.each([
    ["2026-09-04", "2026-09-04T00:00:00.000Z"],
    ["2026-09-04T10:15:30", "2026-09-04T10:15:30.000Z"],
    ["2026-09-04t10:15:30.1z", "2026-09-04T10:15:30.100Z"], // .1 is 100 ms, as 1.47.1 reads it (1.19: 1 ms)
    ["2026-09-04T10:15:30.1234567891Z", "2026-09-04T10:15:30.123Z"], // README D-fraction: 1.47.1 refuses 10 digits
    ["2026-09-04T10:15:30.123456+05:30", "2026-09-04T04:45:30.123Z"], // case: models/dates/in-micros-offset
    ["2026-09-04T10:15:30-01:00", "2026-09-04T11:15:30.000Z"],
    ["2026-02-30T24:00:00Z", "2026-03-03T00:00:00.000Z"], // lenient GregorianCalendar roll-over
    ["0099-01-01", "0099-01-01T00:00:00.000Z"],
    ["0000-06-01", "0000-06-01T00:00:00.000Z"], // read as Java reads it; formatDate refuses to write it back
  ])("date %s is %s (DateTime.parseRfc3339)", (text, iso) => {
    expect(parseDate(text).toISOString()).toBe(iso);
  });

  it("a date without a zone is UTC whatever the host's time zone", () => {
    const tz = process.env.TZ;
    process.env.TZ = "Asia/Kolkata";
    try {
      expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(-330);
      expect(parseDate("2026-09-04T10:15:30").toISOString()).toBe("2026-09-04T10:15:30.000Z");
      expect(parseDate("2026-09-04").toISOString()).toBe("2026-09-04T00:00:00.000Z");
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });

  it.each(["2026-09-04Z", "2026-09-04 10:15:30Z", "2026-9-4", "2026-09-04T10:15Z", "2026-09-04T10:15:30+0530", ""])(
    "date %j is refused",
    (text) => {
      expect(() => parseDate(text, "Loan.details.createdOn")).toThrow(invalid("Loan.details.createdOn"));
    },
  );

  it("Repayment.lastUpdatedOn is read (case: models/dropped/repayment-lastUpdatedOn-in)", () => {
    const s = read('{"details":{"repayments":[{"lastUpdatedOn":"2026-10-01T12:00:01.000Z"}]}}', "RepaymentSchedule");
    expect(s.details).toEqual({ repayments: [{ lastUpdatedOn: new Date("2026-10-01T12:00:01Z") }] });
  });

  it("the TS-only Application.isActiveCreditApprovalPresent is read, and sent back when set (README)", () => {
    const app = read('{"applicationId":"a","isActiveCreditApprovalPresent":true}', "Application");
    expect(app).toEqual({ applicationId: "a", isActiveCreditApprovalPresent: true, version: 0n });
    expect(write(app, "Application")).toBe('{"applicationId":"a","isActiveCreditApprovalPresent":true,"version":0}');
  });

  it("an unknown enum value is read as its string (README D-enum; case: models/enum-in/unknown-value)", () => {
    expect(read('{"accountLockStatus":"SOMETHING_NEW"}', "AccountLock")).toEqual({
      accountLockStatus: "SOMETHING_NEW",
      allowedUpdates: [],
      version: 0n,
    });
  });

  it("statusReasonCode is kept only for ABANDONED, and for REJECTED with a category (ApplicationDetailsMapperImpl.getStatusReasonCode)", () => {
    const code = (status: string, details: string) =>
      (read(`{"applicationStatus":"${status}","details":${details}}`, "Application").details as JsonObject)
        .statusReasonCode;
    expect(code("ABANDONED", '{"statusReasonCode":"OTHERS"}')).toBe("OTHERS");
    expect(code("REJECTED", '{"rejectionCategory":"KYC","statusReasonCode":"FRAUD"}')).toBe("FRAUD");
    expect(code("REJECTED", '{"statusReasonCode":"FRAUD"}')).toBeUndefined();
    expect(code("APPROVED", '{"rejectionCategory":"KYC","statusReasonCode":"FRAUD"}')).toBeUndefined();
    // case: models/parse/application-without-details
    expect(read('{"applicationId":"a","applicationStatus":"REJECTED"}', "Application")).toEqual({
      applicationId: "a",
      applicationStatus: "REJECTED",
      version: 0n,
    });
  });
});

describe("members the SDK does not model (case: models/parse/unknown-fields-dropped-by-composite)", () => {
  it("are kept on the decoded object, not enumerable, and sent again with that object, also nested and named __proto__", () => {
    const loan = read('{"loanId":"l","future":{"x":1},"__proto__":"p","details":{"next":[1,2]}}');
    expect(Object.keys(loan).sort()).toEqual(["details", "loanId", "version"]);
    expect(stringifyJson(unknownFields(loan) as JsonObject)).toBe('{"future":{"x":1},"__proto__":"p"}');
    expect(unknownFields(loan.details as object)).toEqual({ next: [new JsonNumber("1"), new JsonNumber("2")] });
    expect(unknownFields(read("{}"))).toBeUndefined();
    expect(unknownFields(null as unknown as object)).toBeUndefined();
    // The cross-copy keys are a compatibility contract (util/brand.ts): pinned literally.
    expect((loan as Record<symbol, unknown>)[Symbol.for("@amazon/amazon-lpg-api-sdk-js/Model.unknownFields")]).toBe(
      unknownFields(loan),
    );
    expect((loan as Record<symbol, unknown>)[Symbol.for("@amazon/amazon-lpg-api-sdk-js/Model.schemaName")]).toBe(
      "Loan",
    );
    expect(() =>
      checkModel({ [Symbol.for("@amazon/amazon-lpg-api-sdk-js/Model.schemaName")]: "Offer" }, "Loan"),
    ).toThrow("must be of type Loan, not Offer");
    loan.loanId = "changed";
    // A spread copy of the top level loses the top-level members; the nested decoded details keep theirs.
    expect(write({ ...loan })).toBe('{"details":{"next":[1,2],"term":0},"loanId":"changed","version":0}');
    expect(write(loan)).toBe(
      '{"__proto__":"p","details":{"next":[1,2],"term":0},"future":{"x":1},"loanId":"changed","version":0}',
    );
    expect(Object.getPrototypeOf(encode(loan, "Loan"))).toBe(Object.prototype);
  });

  it("travel only with that object: a spread copy sends none of them", () => {
    const loan = read('{"loanId":"l","future":1}');
    expect(write({ ...loan, loanId: "c" })).toBe('{"loanId":"c","version":0}');
  });

  it("are frozen, all the way down, so what is sent back is what was read", () => {
    const loan = read('{"loanId":"l","extra":{"list":[{"a":1}]}}');
    const extra = unknownFields(loan)!;
    expect(
      Object.isFrozen(extra) && Object.isFrozen(extra.extra) && Object.isFrozen((extra.extra as JsonObject).list),
    ).toBe(true);
    expect(() => ((extra as JsonObject).loanId = "from-unknown")).toThrow(TypeError);
    expect(write(loan)).toBe('{"extra":{"list":[{"a":1}]},"loanId":"l","version":0}');
  });
});

describe("requireKnownEnums: a GET result the client will write back must hold only known values (Java throws on the GET)", () => {
  const app = (s: string) => read(s, "Application");
  it("returns the model when every enum value is known, also nested and in lists; skips non-strings and nulls", () => {
    const ok = app('{"applicationStatus":"ABANDONED","details":{"statusReasonCode":"OTHERS"}}');
    expect(requireKnownEnums(ok, "Application")).toBe(ok);
    requireKnownEnums(
      app('{"applicationStatus":"REJECTED","details":{"rejectionCategory":"KYC","statusReasonCode":"FRAUD"}}'),
      "Application",
    );
    requireKnownEnums(
      read('{"allowedUpdates":["UNLOCK","RELOCK"],"accountLockStatus":"LOCKED"}', "AccountLock"),
      "AccountLock",
    );
    requireKnownEnums({ details: { repayments: [null, { repaymentStatus: "PAID" }] } }, "RepaymentSchedule");
    requireKnownEnums({ allowedUpdates: [1], accountLockStatus: 2 }, "AccountLock");
    requireKnownEnums({ allowedUpdates: "UNLOCK" }, "AccountLock");
    // A caller-built REJECTED application without a category: no code list to check the code against.
    requireKnownEnums({ applicationStatus: "REJECTED", details: { statusReasonCode: "X" } }, "Application");
  });

  it.each([
    ['{"applicationStatus":"PAUSED"}', "Application.applicationStatus", "PAUSED"],
    [
      '{"applicationStatus":"ABANDONED","details":{"statusReasonCode":"FRAUD"}}',
      "Application.details.statusReasonCode",
      "FRAUD",
    ],
    [
      '{"applicationStatus":"REJECTED","details":{"rejectionCategory":"KYC","statusReasonCode":"OTHERS"}}',
      "Application.details.statusReasonCode",
      "OTHERS",
    ],
  ])("%s", (body, at, value) => {
    expect(() => requireKnownEnums(app(body), "Application")).toThrow(
      new LPGInvalidResponseError(
        `Invalid response: ${at} is "${value}", a value this SDK does not know, so it does not write the object back (Java refuses it on the GET)`,
      ),
    );
  });

  it("names the list element, also of a list of objects, and escapes and shortens the value", () => {
    expect(() =>
      requireKnownEnums(read('{"allowedUpdates":["UNLOCK","NEW\\n"]}', "AccountLock"), "AccountLock"),
    ).toThrow('AccountLock.allowedUpdates[1] is "NEW\\u000a"');
    expect(() =>
      requireKnownEnums(
        read('{"details":{"repayments":[{},{"repaymentStatus":"GONE"}]}}', "RepaymentSchedule"),
        "RepaymentSchedule",
        "s",
      ),
    ).toThrow('s.details.repayments[1].repaymentStatus is "GONE"');
    expect(() => requireKnownEnums(read(`{"loanStatus":"${"G".repeat(300)}"}`), "Loan", "loan")).toThrow(
      `loan.loanStatus is "${"G".repeat(100)}...", a value`,
    );
  });
});

describe("vectors", () => {
  it("every excluded case (where a port may differ from Java) is pinned above by its id", () => {
    const excluded = vectors<{ excluded: { id: string }[] }>("codec.json").excluded;
    expect(excluded).toHaveLength(11);
    const self = readFileSync(join(import.meta.dirname, "codec.test.ts"), "utf8");
    for (const { id } of excluded) expect(self, id).toContain(`case: ${id}`);
  });
});
