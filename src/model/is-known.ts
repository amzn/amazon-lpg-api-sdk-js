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
 * A type guard for the enum value lists (`LoanStatus`, `OfferStatus`, `ApplicationRejectionCode.KYC`, ...): true when
 * `value` is one of the values in `list`, and then narrows it to the list's literal type:
 * `if (isKnown(LoanStatus, loan.loanStatus)) { ... }`. `null` and `undefined` are never known. The lists are readonly
 * tuples of literals, so `LoanStatus.includes(loan.loanStatus)` does not compile (TS2345: a `string` is not one of the
 * literals), and a value read from LPG may be one this SDK does not know (it is passed through as a plain string).
 */
export function isKnown<T extends string>(list: readonly T[], value: string | null | undefined): value is T {
  return (list as readonly (string | null | undefined)[]).includes(value);
}
