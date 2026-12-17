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
 * toWireJson / fromWireJson (src/wire/model-json.ts, over the codec in src/wire/codec.ts), checked against what the
 * Java SDK itself sent and returned (test/vectors/codec.json: the Java SDK's exact request bytes for a model, and
 * the Java model it returned for a response body; see the file's `source`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Decimal, decimalWireText } from "../src/model/decimal.js";
import { LPGInvalidResponseError } from "../src/errors/errors.js";
import { JsonNumber, isJsonObject, parseJson, type JsonValue } from "../src/wire/json.js";
import { unknownFields } from "../src/wire/codec.js";
import { fromWireJson, toWireJson } from "../src/wire/model-json.js";
import { schema, schemaNameList, type FieldType, type SchemaName } from "../src/wire/schema.js";

interface Vectors {
  writes: { id: string; schema: SchemaName; model: JsonValue; javaBody: string }[];
  reads: { id: string; schema: SchemaName; body: string; result: JsonValue }[];
}
const V = parseJson(readFileSync(join(import.meta.dirname, "vectors/codec.json"), "utf8")) as unknown as Vectors;

/**
 * The vectors write `statusReasonCode` (a Java interface type) qualified, `ApplicationRejectionCode.KYC.FRAUD`; TS
 * holds `FRAUD`.
 */
const unqualified = (name: string, v: string) =>
  name === "statusReasonCode" ? v.replace(/^Application(?:Rejection|Abandon)Code\.(?:[A-Z_]+\.)?/, "") : v;

/** A Java model (the vectors' model JSON) as the TS model a caller would build: Decimal, bigint, Date. */
function fromJava(v: JsonValue, t: FieldType, name: string): unknown {
  if (typeof t === "object") {
    if ("list" in t) return (v as JsonValue[]).map((x) => fromJava(x, t.list, name));
    if (!isJsonObject(v)) throw new Error(`${name} is not an object`);
    const fields = new Map(schema(t.obj as SchemaName).fields.map((f) => [f.name, f]));
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      const f = fields.get(k);
      if (f === undefined) throw new Error(`${t.obj} has no member ${k}`);
      out[k] = fromJava(x, f.type, k);
    }
    return out;
  }
  const text = v instanceof JsonNumber ? v.text : undefined;
  if (t === "decimal") return Decimal.from(text!);
  if (t === "long" || t === "Long") return BigInt(text!);
  if (t === "int" || t === "Integer") return Number(text);
  if (t === "date") return new Date(v as string);
  if (t === "enum") return unqualified(name, v as string);
  return v;
}

/**
 * A TS model as plain, typed data, so a mismatch shows the exact text and the JS type that differ: a Decimal as
 * `dec:` and Java's `BigDecimal.toString()` (`1E+3` is not `1000`), a bigint as `long:`, a number as `int:`, a Date
 * as `date:` and its ISO text. Anything else of another type stays itself and fails the comparison.
 */
function plain(v: unknown): unknown {
  if (v instanceof Decimal) return `dec:${decimalWireText(v)}`;
  if (typeof v === "bigint") return `long:${v}`;
  if (typeof v === "number") return `int:${v}`;
  if (v instanceof Date) return `date:${v.toISOString()}`;
  if (Array.isArray(v)) return v.map(plain);
  if (typeof v === "object" && v !== null && !(v instanceof JsonNumber))
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}

/**
 * A Java model (the vectors' model JSON) as {@link plain} data, straight from Java's text: a decimal is Java's own
 * `BigDecimal.toString()`, not re-read through Decimal.
 */
function javaPlain(v: JsonValue, t: FieldType, name: string): unknown {
  if (typeof t === "object") {
    if ("list" in t) return (v as JsonValue[]).map((x) => javaPlain(x, t.list, name));
    const fields = new Map(schema(t.obj as SchemaName).fields.map((f) => [f.name, f]));
    return Object.fromEntries(
      Object.entries(v as Record<string, JsonValue>).map(([k, x]) => {
        const f = fields.get(k);
        if (f === undefined) throw new Error(`${t.obj} has no member ${k}`);
        return [k, javaPlain(x, f.type, k)];
      }),
    );
  }
  if (t === "decimal") return `dec:${(v as JsonNumber).text}`;
  return plain(fromJava(v, t, name));
}

describe("toWireJson: the exact bytes the Java SDK signed for the same model", () => {
  it("covers every schema the Java vectors send a whole model of", () => {
    expect(new Set(V.writes.map((w) => w.schema))).toEqual(
      new Set([
        "Loan",
        "CreateOfferAsyncRequest",
        "AccountLock",
        "Application",
        "CreditApproval",
        "CreateLenderLoanDataRequest",
        "CreateLenderCreditApprovalDataRequest",
        "RepaymentSchedule",
        "CreateLenderPortfolioDataRequest",
      ]),
    );
    expect(V.writes).toHaveLength(68);
  });
  it.each(V.writes.map((w) => [w.id, w] as const))("%s", (_, w) => {
    expect(toWireJson(fromJava(w.model, { obj: w.schema }, w.schema) as object, w.schema)).toBe(w.javaBody);
  });
});

describe("fromWireJson: the model the Java SDK returned for the same response body", () => {
  it("covers every resource the Java vectors read", () => {
    expect(new Set(V.reads.map((r) => r.schema))).toEqual(
      new Set([
        "Loan",
        "CreateOfferAsyncResponse",
        "AccountLock",
        "Application",
        "CreditApproval",
        "LenderCreditApprovalData",
        "LenderLoanData",
        "Offer",
        "RepaymentSchedule",
        "LenderPortfolioData",
        "RepaymentCalculationMetadata",
        "LoanRepaymentDetail",
      ]),
    );
    expect(V.reads).toHaveLength(125);
  });
  it.each(V.reads.map((r) => [r.id, r] as const))("%s", (_, r) => {
    expect(plain(fromWireJson(r.body, r.schema))).toEqual(javaPlain(r.result, { obj: r.schema }, r.schema));
  });
});

describe("every model read is written back and reads again as the same model, unmodelled members included", () => {
  it.each(V.reads.map((r) => [r.id, r] as const))("%s", (_, r) => {
    const m = fromWireJson(r.body, r.schema) as object;
    const again = fromWireJson(toWireJson(m, r.schema), r.schema) as object;
    expect(plain(again)).toEqual(plain(m));
    expect(unknownFields(again)).toEqual(unknownFields(m));
    expect(toWireJson(again, r.schema)).toBe(toWireJson(m, r.schema)); // nested unmodelled members too
  });
});

describe("toWireJson / fromWireJson arguments", () => {
  it("know every schema, and only those (the name is shown escaped and shortened)", () => {
    for (const n of schemaNameList) expect(fromWireJson("{}", n), n).toBeTypeOf("object");
    expect(() => toWireJson({}, `${"N".repeat(120)}\n`)).toThrow(
      new TypeError(`Unknown model type: ${"N".repeat(100)}...`),
    );
    expect(() => toWireJson({}, "a\nb")).toThrow(new TypeError("Unknown model type: a\\u000ab"));
    expect(() => toWireJson({}, "Nope")).toThrow(new TypeError("Unknown model type: Nope"));
    expect(() => fromWireJson("{}", "toString")).toThrow(new TypeError("Unknown model type: toString"));
  });

  it("refuse a null model and non-string JSON as Java's @NonNull and String parameters do", () => {
    expect(() => toWireJson(null as unknown as object, "Loan")).toThrow(
      new TypeError("model is marked non-null but is null"),
    );
    expect(() => toWireJson(undefined as unknown as object, "Loan")).toThrow(
      new TypeError("model is marked non-null but is null"),
    );
    expect(() => fromWireJson(Buffer.from("{}") as unknown as string, "Loan")).toThrow(
      new TypeError("json must be a string"),
    );
  });

  it("read JSON null as an empty body (the primitives' defaults), as Java's parser does (it gives an empty DTO)", () => {
    expect(plain(fromWireJson("null", "Loan"))).toEqual({ version: "long:0" });
    expect(() => fromWireJson("[]", "Loan")).toThrow(
      new LPGInvalidResponseError("Invalid response: unexpected value for Loan"),
    );
    expect(() => fromWireJson("{", "Loan")).toThrow(SyntaxError);
    expect(() => fromWireJson("{", "Nope")).toThrow(new TypeError("Unknown model type: Nope"));
  });
});
