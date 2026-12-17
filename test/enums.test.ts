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
 * The enum value lists (src/model/enums.ts), checked against data the Java SDK itself produced
 * (test/vectors/enums.json, written by reflection over the compiled Java SDK: every enum's values() and the wire text
 * the SDK writes).
 * Tests titled "(Java side)" check only the Java data.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as Enums from "../src/model/enums.js";

interface Java {
  enums: Record<string, { values: string[]; wire: string[] }>;
}
const javaVectors = JSON.parse(readFileSync(join(import.meta.dirname, "vectors/enums.json"), "utf8")) as Java;

/** TS-only values, each documented in the README's "Differences from Java". */
const TS_ONLY_ENUM_VALUES: Record<string, string[]> = { ApplicationStatus: ["AUTHORIZED"] };

describe("enums: the Java values() lists, in order, as wire text", () => {
  const ts: Record<string, readonly string[]> = {};
  for (const [k, v] of Object.entries(Enums)) {
    if (k === "ApplicationRejectionCode") {
      for (const [c, codes] of Object.entries(v)) ts[`${k}.${c}`] = codes as readonly string[];
    } else if (k === "VerificationType") {
      ts[k] = Object.values(v);
    } else {
      ts[k] = v as readonly string[];
    }
  }

  it("every Java enum has a TS list, and nothing else is exported", () => {
    expect(new Set(Object.keys(ts))).toEqual(new Set(Object.keys(javaVectors.enums)));
    expect(Object.keys(ts)).toHaveLength(19);
  });

  it("every list and map is frozen, so a caller cannot change what the SDK accepts", () => {
    for (const [k, v] of Object.entries(Enums)) expect(Object.isFrozen(v), k).toBe(true);
    for (const [k, v] of Object.entries(Enums.ApplicationRejectionCode)) expect(Object.isFrozen(v), k).toBe(true);
  });

  it.each(Object.keys(javaVectors.enums))("%s", (name) => {
    const extra = TS_ONLY_ENUM_VALUES[name] ?? [];
    expect(ts[name]!.filter((v) => !extra.includes(v))).toEqual(javaVectors.enums[name]!.wire);
    for (const v of extra) {
      expect(javaVectors.enums[name]!.values).not.toContain(v);
      expect(ts[name]).toContain(v);
    }
  });

  it("(Java side) only VerificationType is written as other than its constant name", () => {
    const differ = Object.entries(javaVectors.enums).filter(([, e]) => e.values.some((v, i) => v !== e.wire[i]));
    expect(differ.map(([n]) => n)).toEqual(["VerificationType"]);
  });

  it("VerificationType's keys are the Java names and its values the wire texts", () => {
    expect(Object.keys(Enums.VerificationType)).toEqual(javaVectors.enums.VerificationType!.values);
    expect(Object.values(Enums.VerificationType)).toEqual(javaVectors.enums.VerificationType!.wire);
    expect(Enums.VerificationType.BANK_ACCOUNT_NUMBER_WITH_ROUTING_NUMBER).toBe("BANK_IDENTIFIER::BANK_ACCOUNT_NUMBER");
  });

  it("types: the request-only enums are closed, the others open (checked by tsc in pretest)", () => {
    // @ts-expect-error the Java constant name is not a VerificationType wire value
    const name: Enums.VerificationType = "BANK_ACCOUNT_NUMBER_WITH_ROUTING_NUMBER";
    // @ts-expect-error TermUnit is request-only, so closed
    const unit: Enums.TermUnit = "YEAR";
    const status: Enums.LoanStatus = "A_STATUS_THE_SERVICE_ADDS_LATER";
    const wire: Enums.VerificationType = Enums.VerificationType.BANK_ACCOUNT_NUMBER_WITH_ROUTING_NUMBER;
    expect([name, unit, status, wire]).toHaveLength(4);
  });

  it("the rejection categories are the keys of ApplicationRejectionCode, in Java's order", () => {
    expect(Object.keys(Enums.ApplicationRejectionCode)).toEqual(javaVectors.enums.ApplicationRejectionCategory!.values);
  });
});
