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
/** isKnown (src/model/is-known.ts): the type guard for the enum value lists. Its narrowing is checked by tsc (npm test type-checks test/). */
import { describe, expect, it } from "vitest";
import { LoanStatus, OfferStatus, type LoanStatus as LoanStatusType } from "../src/model/enums.js";
import { isKnown } from "../src/model/is-known.js";
import type { Loan } from "../src/model/models.js";
import { anyArg } from "./setup/assert.js";

describe("isKnown", () => {
  it("is true for a value in the list and false for any other, including another enum's value", () => {
    expect(LoanStatus.map((s) => isKnown(LoanStatus, s))).toEqual(LoanStatus.map(() => true));
    expect([
      isKnown(LoanStatus, "NEW_STATUS"),
      isKnown(LoanStatus, "active"),
      isKnown(LoanStatus, ""),
      isKnown(LoanStatus, OfferStatus[0]),
    ]).toEqual([false, false, false, false]);
  });

  it("null, undefined and non-strings (a JavaScript caller's) are never known", () => {
    expect([
      isKnown(LoanStatus, null),
      isKnown(LoanStatus, undefined),
      isKnown(LoanStatus, anyArg(0)),
      isKnown(["0"], anyArg(0)),
    ]).toEqual([false, false, false, false]);
  });

  it("narrows a model's open enum member to the list's literals", () => {
    const loan: Loan = { loanStatus: "ACTIVE" };
    const known: (typeof LoanStatus)[number][] = [];
    if (isKnown(LoanStatus, loan.loanStatus)) known.push(loan.loanStatus); // compiles only because it narrows
    const open: LoanStatusType | undefined = loan.loanStatus;
    expect([known, open]).toEqual([["ACTIVE"], "ACTIVE"]);
  });
});
