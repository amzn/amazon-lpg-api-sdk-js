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
 * The wire schema table (src/wire/schema.ts), checked row by row against data the Java SDK itself produced
 * (test/vectors/schema.json, written by reflection over the compiled Java SDK: the DTOs' @Key fields, the model
 * classes' fields, and what the client's mappers do with a null list).
 * Tests titled "(Java side)" check only the Java data.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { schema, schemaNameList, type FieldType, type SchemaName } from "../src/wire/schema.js";

interface JavaDto {
  registryModel?: string;
  nullListReadAsEmpty?: string[] | string;
  nullListSentAsEmpty?: string[] | string | null;
  fields: [field: string, wire: string, type: string][];
}
interface Java {
  dtos: Record<string, JavaDto>;
  models: Record<string, [field: string, type: string, isEnum: boolean][]>;
}
const javaVectors = JSON.parse(readFileSync(join(import.meta.dirname, "vectors/schema.json"), "utf8")) as Java;

/** TS-only members, each documented in the README's "Differences from Java". */
const TS_ONLY_FIELDS: Record<string, string[]> = { Application: ["isActiveCreditApprovalPresent"] };

/** Schema -> the Java wire class it mirrors. */
const DTO: Record<SchemaName, string> = {
  AccountLock: "AccountLockDto",
  Application: "ApplicationDto",
  ApplicationDetails: "ApplicationDto.ApplicationDetails",
  CreditApproval: "CreditApprovalDto",
  CreditApprovalDetails: "CreditApprovalDto.CreditApprovalDetails",
  Loan: "LoanDto",
  LoanDetails: "LoanDto.LoanDetails",
  Offer: "OfferDto",
  OfferDetails: "OfferDto.OfferDetails",
  CreateOfferRequest: "CreateOfferRequest",
  CreateOfferRequestDetails: "CreateOfferRequest.CreateOfferRequestDetails",
  CreateOfferAsyncRequest: "CreateOfferAsyncRequestDto",
  CreateOfferAsyncRequestOfferDetails: "CreateOfferAsyncRequestDto.OfferDetails",
  CreateOfferAsyncResponse: "CreateOfferAsyncResponse",
  RepaymentSchedule: "RepaymentScheduleDto",
  RepaymentScheduleDetails: "RepaymentScheduleDto.RepaymentScheduleDetails",
  Repayment: "RepaymentScheduleDto.RepaymentScheduleDetails.Repayment",
  LoanRepaymentDetail: "LoanRepaymentDetailDto",
  LoanRepayment: "LoanRepaymentDetailDto.LoanRepayment",
  RepaymentScheduleContext: "LoanRepaymentDetailDto.RepaymentScheduleContext",
  RepaymentCalculationMetadata: "RepaymentCalculationMetadataDto",
  PointInTime: "RepaymentCalculationMetadataDto.PointInTime",
  MoneyAmount: "RepaymentCalculationMetadataDto.MoneyAmount",
  CreateLenderPortfolioDataRequest: "CreateLenderPortfolioDataRequestDto",
  CreateLenderCreditApprovalDataRequest: "CreateLenderCreditApprovalDataRequestDto",
  CreateLenderLoanDataRequest: "CreateLenderLoanDataRequestDto",
  LenderPortfolioData: "LenderPortfolioDataDto",
  LenderCreditApprovalData: "LenderCreditApprovalDataDto",
  LenderLoanData: "LenderLoanDataDto",
  LenderPortfolioSnapshotData: "LenderPortfolioSnapshotDataDto",
  LenderPortfolioAggregatedData: "LenderPortfolioAggregatedDataDto",
  LenderCreditApprovalSnapshotData: "LenderCreditApprovalSnapshotDataDto",
  LenderCreditApprovalAggregatedData: "LenderCreditApprovalAggregatedDataDto",
  LenderLoanSnapshotData: "LenderLoanSnapshotDataDto",
  LenderLoanAggregatedData: "LenderLoanAggregatedDataDto",
  VerificationKeyDto: "VerificationKeyDto",
  VerificationRequestDto: "VerificationRequestDto",
  VerificationResultDto: "VerificationResultDto",
  RedirectUrlDto: "RedirectUrlDto",
  PerformanceDataAuthTokenDto: "PerformanceDataAuthTokenDto",
};
const SCHEMA_OF_DTO = new Map(Object.entries(DTO).map(([s, d]) => [d, s]));
/**
 * The Java model class a schema's member names (and enum members) come from. Null for the `...Dto` schemas and for
 * CreateOfferRequest and CreateOfferRequestDetails: Java has no model class for them (its client builds the
 * http.model CreateOfferRequest from an Offer), so they describe the wire class itself. CreateOfferAsyncRequest is the
 * model class callers pass to Java's createOfferAsync (LendingPartnerGatewayClient), which the client maps to its DTO.
 */
const MODEL: Record<SchemaName, string | null> = {
  AccountLock: "AccountLock",
  Application: "Application",
  ApplicationDetails: "ApplicationDetails",
  CreditApproval: "CreditApproval",
  CreditApprovalDetails: "CreditApprovalDetails",
  Loan: "Loan",
  LoanDetails: "LoanDetails",
  Offer: "Offer",
  OfferDetails: "OfferDetails",
  CreateOfferRequest: null,
  CreateOfferRequestDetails: null,
  CreateOfferAsyncRequest: "CreateOfferAsyncRequest",
  CreateOfferAsyncRequestOfferDetails: "CreateOfferAsyncRequest.OfferDetails",
  CreateOfferAsyncResponse: "CreateOfferAsyncResponse",
  RepaymentSchedule: "RepaymentSchedule",
  RepaymentScheduleDetails: "RepaymentScheduleDetails",
  Repayment: "Repayment",
  LoanRepaymentDetail: "LoanRepaymentDetail",
  LoanRepayment: "LoanRepayment",
  RepaymentScheduleContext: "RepaymentScheduleContext",
  RepaymentCalculationMetadata: "RepaymentCalculationMetadata",
  PointInTime: "PointInTime",
  MoneyAmount: "MoneyAmount",
  CreateLenderPortfolioDataRequest: "CreateLenderPortfolioDataRequest",
  CreateLenderCreditApprovalDataRequest: "CreateLenderCreditApprovalDataRequest",
  CreateLenderLoanDataRequest: "CreateLenderLoanDataRequest",
  LenderPortfolioData: "LenderPortfolioData",
  LenderCreditApprovalData: "LenderCreditApprovalData",
  LenderLoanData: "LenderLoanData",
  LenderPortfolioSnapshotData: "LenderPortfolioSnapshotData",
  LenderPortfolioAggregatedData: "LenderPortfolioAggregatedData",
  LenderCreditApprovalSnapshotData: "LenderCreditApprovalSnapshotData",
  LenderCreditApprovalAggregatedData: "LenderCreditApprovalAggregatedData",
  LenderLoanSnapshotData: "LenderLoanSnapshotData",
  LenderLoanAggregatedData: "LenderLoanAggregatedData",
  VerificationKeyDto: null,
  VerificationRequestDto: null,
  VerificationResultDto: null,
  RedirectUrlDto: null,
  PerformanceDataAuthTokenDto: null,
};

const SCALAR: Record<string, FieldType> = {
  String: "string",
  BigDecimal: "decimal",
  DateTime: "date",
  "Map<String,String>": "map",
};
/**
 * The schema type a Java DTO member maps to: enum when the model member is (a list of) an enum, sent as its name.
 */
function expectedType(javaType: string, modelEnum: boolean): FieldType {
  const list = /^List<(.+)>$/.exec(javaType);
  if (list) return { list: expectedType(list[1]!, modelEnum) };
  if (modelEnum) {
    // An enum member goes on the wire as its name: the DTO member is a String (or a list of them).
    if (javaType !== "String") throw new Error(`enum member with DTO type ${javaType}`);
    return "enum";
  }
  if (javaType in SCALAR) return SCALAR[javaType]!;
  if (["Boolean", "boolean", "Integer", "int", "Long", "long"].includes(javaType)) return javaType as FieldType;
  const obj = SCHEMA_OF_DTO.get(javaType);
  if (obj === undefined) throw new Error(`no schema for Java type ${javaType}`);
  return { obj };
}

describe("wire schema: every row against the Java DTO and model", () => {
  it("covers every Java wire class exactly once", () => {
    expect(schemaNameList).toEqual(Object.keys(DTO));
    expect(new Set(Object.values(DTO))).toEqual(new Set(Object.keys(javaVectors.dtos)));
    expect(schemaNameList.length).toBe(Object.keys(javaVectors.dtos).length);
  });

  it.each(schemaNameList)("%s", (name) => {
    const s = schema(name);
    const model = MODEL[name];
    const enums = new Map((model === null ? [] : javaVectors.models[model]!).map(([f, , e]) => [f, e]));
    const expected = javaVectors.dtos[DTO[name]]!.fields.map(([field, wire, type]) => ({
      name: field,
      wire,
      type: expectedType(type, enums.get(field) ?? false),
    }));
    const tsOnly = TS_ONLY_FIELDS[name] ?? [];
    const actual = s.fields
      .filter((f) => !tsOnly.includes(f.name))
      .map(({ name: n, wire, type }) => ({ name: n, wire, type }));
    // Order is not a wire property: the codec writes sorted keys, as google-http-client does.
    const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
    expect(actual.sort(byName)).toEqual(expected.sort(byName));
    if (model !== null) {
      for (const f of actual) expect(enums.has(f.name), `${model}.${f.name} is a Java model member`).toBe(true);
    }
    for (const f of tsOnly) expect(s.names.has(f), `${name}.${f} is in the TS schema`).toBe(true);
    // No two members share a name or a wire name.
    expect(s.names.size).toBe(s.fields.length);
    expect(s.byWire.size).toBe(s.fields.length);
    expect(s.names).toEqual(new Set(s.fields.map((f) => f.name)));
    for (const f of s.fields) expect(s.byWire.get(f.wire)).toBe(f);
  });

  it("the TS-only member is a nullable Boolean absent from Java, and the one rename is Java's @Key", () => {
    expect(javaVectors.models.Application!.map(([f]) => f)).not.toContain("isActiveCreditApprovalPresent");
    expect(schema("Application").fields.find((f) => f.name === "isActiveCreditApprovalPresent")).toEqual({
      name: "isActiveCreditApprovalPresent",
      wire: "isActiveCreditApprovalPresent",
      type: "Boolean",
    });
    const renamed = schemaNameList.flatMap((n) =>
      schema(n)
        .fields.filter((f) => f.wire !== f.name)
        .map((f) => `${n}.${f.name}->${f.wire}`),
    );
    expect(renamed).toEqual(["LoanDetails.totalFeesRepaid->totalFeeRepaid"]);
  });

  it("the table is frozen down to each field's kind, and an unknown name is refused", () => {
    expect(Object.isFrozen(schemaNameList)).toBe(true);
    for (const n of schemaNameList) {
      expect(Object.isFrozen(schema(n)), n).toBe(true);
      expect(Object.isFrozen(schema(n).fields), n).toBe(true);
      for (const f of schema(n).fields) {
        expect(Object.isFrozen(f), `${n}.${f.name}`).toBe(true);
        for (let t: unknown = f.type; typeof t === "object" && t !== null; t = (t as { list?: unknown }).list) {
          expect(Object.isFrozen(t), `${n}.${f.name} kind`).toBe(true);
        }
      }
    }
    expect(() => schema("Nope" as SchemaName)).toThrow(new TypeError("Unknown schema: Nope"));
  });

  it("(Java side) the mappers default the same lists in both directions, so one emptyListDefault flag fits", () => {
    const both = Object.entries(javaVectors.dtos).filter(
      ([, d]) => Array.isArray(d.nullListReadAsEmpty) && Array.isArray(d.nullListSentAsEmpty),
    );
    expect(both.length).toBeGreaterThan(0);
    for (const [dto, d] of both) {
      expect([...(d.nullListReadAsEmpty as string[])].sort(), dto).toEqual(
        [...(d.nullListSentAsEmpty as string[])].sort(),
      );
    }
  });

  it("emptyListDefault is set exactly where Java's mappers turn a null list into [] (both directions)", () => {
    const java = new Set<string>();
    for (const [dto, d] of Object.entries(javaVectors.dtos)) {
      for (const dir of [d.nullListReadAsEmpty, d.nullListSentAsEmpty]) {
        if (!Array.isArray(dir)) continue;
        for (const path of dir) {
          let at = SCHEMA_OF_DTO.get(dto) as SchemaName;
          const parts = path.split(".");
          for (const p of parts.slice(0, -1))
            at = (schema(at).fields.find((f) => f.name === p)!.type as { obj: SchemaName }).obj;
          java.add(`${at}.${parts.at(-1)}`);
        }
      }
    }
    const ts = schemaNameList.flatMap((n) =>
      schema(n)
        .fields.filter((f) => f.emptyListDefault)
        .map((f) => `${n}.${f.name}`),
    );
    expect(ts.sort()).toEqual([...java].sort());
    expect(ts).toEqual(["AccountLock.allowedUpdates", "LoanRepaymentDetail.repayments"]);
    for (const n of schemaNameList) {
      for (const f of schema(n).fields) {
        if (!f.emptyListDefault) expect(f).not.toHaveProperty("emptyListDefault");
      }
    }
  });

  it("(Java side) every mapped DTO with a list anywhere below it was probed (its mapper did not throw)", () => {
    const hasList = (dto: string): boolean =>
      javaVectors.dtos[dto]!.fields.some(([, , t]) => t.startsWith("List<") || (t in javaVectors.dtos && hasList(t)));
    const probed = Object.entries(javaVectors.dtos).filter(([dto, d]) => d.registryModel !== undefined && hasList(dto));
    expect(probed.map(([dto]) => dto).sort()).toEqual([
      "AccountLockDto",
      "LoanRepaymentDetailDto",
      "RepaymentScheduleDto",
    ]);
    for (const [, d] of probed) expect([d.nullListReadAsEmpty, d.nullListSentAsEmpty].every(Array.isArray)).toBe(true);
  });
});
