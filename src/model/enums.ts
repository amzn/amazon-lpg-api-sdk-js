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
 * Enumerations. Most are an array of the wire values plus an open union type; {@link ApplicationRejectionCode} groups
 * its arrays by category, and {@link VerificationType} is a map. Every enum goes on the wire as its constant name,
 * except `VerificationType` (see there). A value the SDK does not know is passed through as a plain string when read
 * (Java throws IllegalArgumentException); on a write, where Java's type is an enum, the codec refuses it before any
 * request, as Java's compiler would (rejection codes are not checked: Java types them as an interface, not an enum).
 * See README "Differences from Java" (unknown enum values). The request-only {@link TermUnit} and
 * {@link VerificationType} are closed unions. Arrays and maps are frozen (as the Java enums are fixed), so no caller
 * can change what the SDK accepts.
 */

/**
 * A known literal or any other string. The `string & NonNullable<unknown>` half (the `string & {}` idiom) keeps editor
 * completion for the known literals, which a plain `| string` would collapse away.
 */
export type OpenEnum<T extends string> = T | (string & NonNullable<unknown>);

export const AccountLockAllowedUpdates = Object.freeze(["UNLOCK", "RELOCK"] as const);
export type AccountLockAllowedUpdates = OpenEnum<(typeof AccountLockAllowedUpdates)[number]>;

export const AccountLockStatus = Object.freeze(["UNLOCKED", "LOCKED", "PARTNER_CONFIRMED"] as const);
export type AccountLockStatus = OpenEnum<(typeof AccountLockStatus)[number]>;

export const ApplicationStatus = Object.freeze([
  "CREATED",
  // Returned by the Lending Partner Gateway (LPG) service (its API documentation lists it) but not in Java 1.0.0's
  // ApplicationStatus enum, which throws on it (README "Differences from Java").
  "AUTHORIZED",
  "RECEIVED",
  "APPROVED",
  "APPROVED_WITH_PENDING_SELLER_ACTION",
  "CONFIRMED",
  "REJECTED",
  "CLOSED",
  "ABANDONED",
] as const);
export type ApplicationStatus = OpenEnum<(typeof ApplicationStatus)[number]>;

export const ApplicationAbandonCode = Object.freeze([
  "NOT_REACHABLE",
  "DOCUMENTS_NOT_PROVIDED",
  "UNFINISHED_APPLICATION",
  "OTHER_APPLICATION_CONFIRMED",
  "OTHER_APPLICATION_REJECTED",
  "SELLER_WITHDREW_APPLICATION",
  "SELLER_FAILED_TO_RESUBMIT",
  "SELLER_FAILED_TO_ACCEPT",
  "APPLICATION_INCOMPATIBLE",
  "CREDIT_APPROVAL_CLOSED_BEFORE_REFINANCE_APPLICATION_NOT_CONFIRMED",
  "OTHERS",
] as const);
export type ApplicationAbandonCode = OpenEnum<(typeof ApplicationAbandonCode)[number]>;

export const ApplicationRejectionCategory = Object.freeze([
  "KYC",
  "COMPLIANCE",
  "POLICY",
  "SELLER_REJECT",
  "BUREAU",
] as const);
export type ApplicationRejectionCategory = OpenEnum<(typeof ApplicationRejectionCategory)[number]>;

/**
 * Rejection codes per category (Java nested enums `ApplicationRejectionCode.KYC` etc.). To list every code of every
 * category, use `Object.values(ApplicationRejectionCode).flat()`.
 */
export const ApplicationRejectionCode = Object.freeze({
  KYC: Object.freeze([
    "IDENTITY_PROOF_NOT_VERIFIABLE",
    "ADDRESS_PROOF_NOT_VERIFIABLE",
    "CRIME_LITIGATION_GOVERNMENT_POLICY_VIOLATION_HISTORY",
    "COMPANY_IDENTITY_PROOF_NOT_VERIFIABLE",
    "SANCTION_AND_POLITICAL_PERSON_CHECK_FAILED",
    "NEGATIVE_NEWS_CHECK_FAILED",
    "FINANCIAL_CRIME_RISK_CHECK_FAILED",
    // The Lending Partner Gateway (LPG) API's wire value (Java ApplicationRejectionCode.KYC); part of the API contract,
    // so the client keeps the spelling.
    "LENDER_BLACKLISTED",
    "FRAUD",
  ] as const),
  COMPLIANCE: Object.freeze(["GST_NOT_FILED", "VAT_RETURNS_NOT_FILED"] as const),
  POLICY: Object.freeze([
    "NO_OWNERSHIP_PROOF",
    "DECLINE_IN_PAYMENTS",
    "SELLER_OVERLEVERAGED",
    "SELLER_HAS_LOANS_WITH_OTHER_BANKS",
    "OUTSIDE_SERVICE_OR_LOCATION",
    "NO_ELIGIBLE_PERSONAL_GUARANTOR",
    "IRREGULAR_OPERATING_METRICS",
    "APPLICANT_AGE",
    "EXISTING_CUSTOMER",
    "LOAN_LIKELY_USED_FOR_NON_COMMERCIAL",
    "INTELLECTUAL_PROPERTY_VIOLATION",
    "FAILED_PREQUALIFICATION",
    "FAILED_APPLICATION_CRITERIA",
    "OTHERS",
  ] as const),
  SELLER_REJECT: Object.freeze([
    "PROCESSING_FEE",
    "LOCKING_ACCOUNT",
    "INTEREST_RATE",
    "LOAN_PRODUCT_TYPE",
    "LOAN_TENURE",
    "NEW_ACCOUNT_OPENING",
    "NO_RESPONSE_FROM_SELLER",
  ] as const),
  BUREAU: Object.freeze([
    "CREDIT_SCORE_BELOW_LENDER_THRESHOLD",
    "TOO_MANY_RECENT_INQUIRIES",
    "DEFAULT_OR_OVERDUE_HISTORY",
  ] as const),
} as const);
export type ApplicationRejectionCode = OpenEnum<
  (typeof ApplicationRejectionCode)[keyof typeof ApplicationRejectionCode][number]
>;

/**
 * `ApplicationDetails.statusReasonCode`: an abandon code (ABANDONED) or a rejection code of `rejectionCategory`
 * (REJECTED).
 */
export type ApplicationStatusCode = ApplicationAbandonCode | ApplicationRejectionCode;

export const BankIdCodeType = Object.freeze([
  "ROUTING_NUMBER",
  "CNAPS",
  "BRANCH_CODE",
  "IFSC",
  "BIC",
  "SORT_CODE",
] as const);
export type BankIdCodeType = OpenEnum<(typeof BankIdCodeType)[number]>;

export const CreditApprovalStatus = Object.freeze(["ACTIVE", "CLOSED"] as const);
export type CreditApprovalStatus = OpenEnum<(typeof CreditApprovalStatus)[number]>;

export const DataReportingFrequency = Object.freeze(["DAILY", "WEEKLY", "MONTHLY"] as const);
export type DataReportingFrequency = OpenEnum<(typeof DataReportingFrequency)[number]>;

export const LoanStatus = Object.freeze(["ACTIVE", "OVERDUE", "CLOSED", "COLLECTIONS"] as const);
export type LoanStatus = OpenEnum<(typeof LoanStatus)[number]>;

export const OfferStatus = Object.freeze(["OPEN", "INQUIRED", "APPLIED"] as const);
export type OfferStatus = OpenEnum<(typeof OfferStatus)[number]>;

export const OfferType = Object.freeze(["NEW", "REFINANCE"] as const);
export type OfferType = OpenEnum<(typeof OfferType)[number]>;

export const RepaymentStatus = Object.freeze(["PAID", "UNPAID", "REMOVED"] as const);
export type RepaymentStatus = OpenEnum<(typeof RepaymentStatus)[number]>;

/**
 * Used only by `CreateOfferAsyncRequest.details.termUnit` (Java `CreateOfferAsyncRequest.OfferDetails`); every other
 * `termUnit` is a free string. Request-only, so a closed union: an unknown value is refused anyway.
 */
export const TermUnit = Object.freeze(["DAY", "MONTH", "WEEK"] as const);
export type TermUnit = (typeof TermUnit)[number];

/**
 * Bank verification type. The values are the wire texts (Java's mapper sends `getValue()`), which differ from the Java
 * constant name for the routing variant: `BANK_ACCOUNT_NUMBER_WITH_ROUTING_NUMBER` is sent as
 * `BANK_IDENTIFIER::BANK_ACCOUNT_NUMBER`. Refer to a value through this map
 * (`VerificationType.BANK_ACCOUNT_NUMBER_WITH_ROUTING_NUMBER`): the Java constant name itself is not a value. The
 * client picks the value from whether a routing number is given, so callers do not pass it.
 */
export const VerificationType = Object.freeze({
  BANK_ACCOUNT_NUMBER: "BANK_ACCOUNT_NUMBER",
  BANK_ACCOUNT_NUMBER_WITH_ROUTING_NUMBER: "BANK_IDENTIFIER::BANK_ACCOUNT_NUMBER",
} as const);
export type VerificationType = (typeof VerificationType)[keyof typeof VerificationType];
