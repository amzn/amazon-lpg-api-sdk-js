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
 * Field schemas of every model and wire DTO (mirrors the Java `model` and `http/model` packages). The wire name equals
 * the model name except where `wire` is given. Kinds:
 * - `string`, `decimal`, `date`, `Boolean`, `Integer`, `Long`, `enum`: nullable, omitted when unset; `enum` is a member
 *   Java models as an enum (or the `ApplicationStatusCode` interface) and sends as its name; which list applies, and
 *   whether a write is checked, is decided by the codec, not by this table;
 * - `int`, `long`, `boolean`: Java primitives, always sent (0 / false when unset) and always set on results;
 * - `obj`, `list`, `map` (`Map<String,String>`).
 * The integer kinds hold a JS `number`: the codec reads them losslessly and refuses a value outside the safe-integer
 * range rather than rounding it. The table, every `Schema`, `Field` and kind are frozen; `byWire` and `names` are a
 * Map and a Set, read-only by type only (Object.freeze does not stop `Map.set`).
 */
export type FieldType =
  | "string"
  | "decimal"
  | "date"
  | "Boolean"
  | "boolean"
  | "Integer"
  | "int"
  | "Long"
  | "long"
  | "enum"
  | "map"
  | { obj: string }
  | { list: FieldType };

export interface Field {
  readonly name: string;
  readonly wire: string;
  readonly type: FieldType;
  /**
   * AccountLock.allowedUpdates and LoanRepaymentDetail.repayments: null is sent as [] and read as [] (Java mappers).
   */
  readonly emptyListDefault?: true;
}

export interface Schema {
  /** Frozen. */
  readonly fields: readonly Field[];
  /** The fields by wire name. Read-only by type only: a Map (Object.freeze does not stop `Map.set`). */
  readonly byWire: ReadonlyMap<string, Field>;
  /** The model member names. Read-only by type only: a Set (Object.freeze does not stop `Set.add`). */
  readonly names: ReadonlySet<string>;
}

// Short names for the common kinds, so each row stays on one line.
/** `string` */
const S = "string";
/** `decimal` */
const D = "decimal";
/** `date` (T for time: Java `DateTime`) */
const T = "date";
/** `int` (Java primitive) */
const I = "int";
/** `enum` (sent as the constant name) */
const E = "enum";
type Spec = [name: string, type: FieldType, wire?: string];

const COMMON: Spec[] = [
  ["marketplaceCountry", S],
  ["productCode", S],
  ["partnerCode", S],
  ["lastUpdatedBy", S],
  ["lastUpdatedOn", T],
  ["version", "long"],
  ["apiVersion", S],
];
const OFFER_TERMS: Spec[] = [
  ["minApr", D],
  ["maxApr", D],
  ["minInterest", D],
  ["maxInterest", D],
  ["minRepaymentRate", D],
  ["maxRepaymentRate", D],
  ["minAmount", D],
  ["maxAmount", D],
];
const LENDER_REQUEST: Spec[] = [
  ["idempotencyKey", S],
  ["marketplaceCountry", S],
  ["partnerCode", S],
  ["productCode", S],
  ["snapshotDate", T],
  ["currencyCode", S],
  ["createdBy", S],
];
const LENDER_DATA: Spec[] = [
  ["marketplaceCountry", S],
  ["partnerCode", S],
  ["productCode", S],
  ["currencyCode", S],
  ["snapshotDate", T],
  ["dataReportingFrequency", E],
  ["createdOn", T],
  ["createdBy", S],
  ["lastUpdatedOn", T],
  ["lastUpdatedBy", S],
  ["version", "long"],
  ["apiVersion", S],
];
const AGG_DATES: Spec[] = [
  ["aggregationIntervalStartDate", T],
  ["aggregationIntervalEndDate", T],
];

const SPECS = {
  AccountLock: [
    ...COMMON,
    ["accountLockId", S],
    ["accountTail", S],
    ["bankIdCode", S],
    ["bankIdCodeType", E],
    ["accountLockStatus", E],
    ["unlockReasonCode", S],
    ["allowedUpdates", { list: E }],
  ],
  Application: [
    ...COMMON,
    ["applicationId", S],
    ["offerId", S],
    ["applicationStatus", E],
    ["details", { obj: "ApplicationDetails" }],
    // Returned by the Lending Partner Gateway (LPG) service (its API documentation lists it) but not in Java 1.0.0's
    // Application model, which drops it (README "Differences from Java").
    ["isActiveCreditApprovalPresent", "Boolean"],
  ],
  ApplicationDetails: [
    ["accountLockId", S],
    ["offerTerm", I],
    ["offerTermUnit", S],
    ["offerMinApr", D],
    ["offerMaxApr", D],
    ["offerMinInterest", D],
    ["offerMaxInterest", D],
    ["offerMinRepaymentRate", D],
    ["offerMaxRepaymentRate", D],
    ["offerMinAmount", D],
    ["offerMaxAmount", D],
    ["requestTerm", I],
    ["requestTermUnit", S],
    ["requestApr", D],
    ["requestInterest", D],
    ["requestRepaymentRate", D],
    ["requestAmount", D],
    ["approvedTerm", I],
    ["approvedTermUnit", S],
    ["approvedApr", D],
    ["approvedInterest", D],
    ["approvedRepaymentRate", D],
    ["approvedAmount", D],
    ["accountLockRequired", "Boolean"],
    ["accountChangeRequired", "Boolean"],
    ["currency", S],
    ["rejectionCategory", E],
    ["statusReasonCode", E],
    ["createdOn", T],
    ["receivedOn", T],
    ["approvedOn", T],
    ["approvedWithPendingSellerActionOn", T],
    ["rejectedOn", T],
    ["abandonedOn", T],
    ["confirmedOn", T],
    ["closedOn", T],
    ["automatedRepaymentsEnabled", "Boolean"],
  ],
  CreditApproval: [
    ...COMMON,
    ["creditApprovalId", S],
    ["applicationId", S],
    ["creditApprovalStatus", E],
    ["details", { obj: "CreditApprovalDetails" }],
  ],
  CreditApprovalDetails: [
    ["term", I],
    ["termUnit", S],
    ["apr", D],
    ["interest", D],
    ["repaymentRate", D],
    ["amount", D],
    ["currency", S],
    ["processingFee", D],
  ],
  Loan: [
    ...COMMON,
    ["loanId", S],
    ["creditApprovalId", S],
    ["loanStatus", E],
    ["idempotencyKey", S],
    ["details", { obj: "LoanDetails" }],
  ],
  LoanDetails: [
    ["term", I],
    ["termUnit", S],
    ["apr", D],
    ["interest", D],
    ["repaymentRate", D],
    ["amount", D],
    ["currency", S],
    ["processingFee", D],
    ["totalPrincipalRepaid", D],
    ["totalInterestRepaid", D],
    ["totalFeesRepaid", D, "totalFeeRepaid"],
    ["outstandingPrincipalBalance", D],
    ["pastDueAmount", D],
    ["pastDuePeriod", "Integer"],
    ["pastDuePeriodUnit", S],
    ["matureOn", T],
    ["createdOn", T],
    ["closedOn", T],
    ["automatedRepaymentsEnabled", "Boolean"],
  ],
  Offer: [
    ...COMMON,
    ["offerId", S],
    ["offerStatus", E],
    ["details", { obj: "OfferDetails" }],
    ["offerDataset", "map"],
    ["latestDataset", "map"],
    ["offerCategory", S],
    ["partnerOfferId", S],
  ],
  OfferDetails: [
    ["term", I],
    ["termUnit", S],
    ...OFFER_TERMS,
    ["currency", S],
    ["heuristicVersion", S],
    ["expireOn", T],
    ["automatedRepaymentsRequired", "Boolean"],
  ],
  /**
   * createOffer body (Java http.model CreateOfferRequest, which Java's client builds from an Offer and never sets
   * offerType or referenceCreditApprovalId on; the SDK does the same).
   */
  CreateOfferRequest: [
    ["marketplaceCountry", S],
    ["productCode", S],
    ["partnerCode", S],
    ["merchantId", S],
    ["idempotencyKey", S],
    ["offerType", S],
    ["referenceCreditApprovalId", S],
    ["details", { obj: "CreateOfferRequestDetails" }],
  ],
  CreateOfferRequestDetails: [
    ["term", I],
    ["termUnit", S],
    ...OFFER_TERMS,
    ["currency", S],
    ["expireOn", T],
    ["automatedRepaymentsRequired", "Boolean"],
  ],
  CreateOfferAsyncRequest: [
    ["offerType", E],
    ["marketplaceCountry", S],
    ["productCode", S],
    ["partnerCode", S],
    ["merchantId", S],
    ["idempotencyKey", S],
    ["referenceCreditApprovalId", S],
    ["details", { obj: "CreateOfferAsyncRequestOfferDetails" }],
  ],
  CreateOfferAsyncRequestOfferDetails: [
    ["term", I],
    ["termUnit", E],
    ...OFFER_TERMS,
    ["currency", S],
    ["automatedRepaymentsRequired", "Boolean"],
    ["expireOn", S], // a String in Java's CreateOfferAsyncRequestDto.OfferDetails, not a DateTime
  ],
  CreateOfferAsyncResponse: [
    ["responseCode", S],
    ["responseMessage", S],
    ["requestId", S],
  ],
  RepaymentSchedule: [
    ["repaymentScheduleId", S],
    ["loanId", S],
    ["marketplaceCountry", S],
    ["productCode", S],
    ["partnerCode", S],
    ["details", { obj: "RepaymentScheduleDetails" }],
    ["version", "long"],
    ["lastUpdatedBy", S],
    ["lastUpdatedOn", T],
    ["apiVersion", S],
  ],
  RepaymentScheduleDetails: [
    ["createdOn", T],
    ["repayments", { list: { obj: "Repayment" } }],
  ],
  Repayment: [
    ["dueOn", T],
    ["totalDueAmount", D],
    ["principalDueAmount", D],
    ["interestDueAmount", D],
    ["feeDueAmount", D],
    ["repaymentStatus", E],
    ["paidOn", T],
    ["totalPaidAmount", D],
    ["principalPaidAmount", D],
    ["interestPaidAmount", D],
    ["feePaidAmount", D],
    ["lastUpdatedOn", T],
    ["lastUpdatedBy", S],
  ],
  LoanRepaymentDetail: [
    ["loanId", S],
    ["repayments", { list: { obj: "LoanRepayment" } }],
  ],
  LoanRepayment: [
    ["repaymentId", S],
    ["reconciliationId", S],
    ["amount", D],
    ["timeOfInitiation", T],
    ["status", S],
    ["currency", S],
    ["repaymentScheduleContext", { obj: "RepaymentScheduleContext" }],
  ],
  RepaymentScheduleContext: [["lastUpdatedOn", T]],
  RepaymentCalculationMetadata: [
    ["creditApprovalId", S],
    ["pointInTime", { obj: "PointInTime" }],
    ["expectedPayoutDate", T],
    ["referenceTime", "Long"],
  ],
  PointInTime: [
    ["baseAmount", { obj: "MoneyAmount" }],
    ["netPayable", { obj: "MoneyAmount" }],
  ],
  MoneyAmount: [
    ["amount", D],
    ["currencyCode", S],
  ],
  CreateLenderPortfolioDataRequest: [
    ...LENDER_REQUEST,
    ["lenderPortfolioSnapshotData", { obj: "LenderPortfolioSnapshotData" }],
    ["lenderPortfolioAggregatedData", { obj: "LenderPortfolioAggregatedData" }],
  ],
  CreateLenderCreditApprovalDataRequest: [
    ...LENDER_REQUEST,
    ["creditApprovalId", S],
    ["lenderCreditApprovalSnapshotData", { obj: "LenderCreditApprovalSnapshotData" }],
    ["lenderCreditApprovalAggregatedData", { obj: "LenderCreditApprovalAggregatedData" }],
  ],
  CreateLenderLoanDataRequest: [
    ...LENDER_REQUEST,
    ["loanId", S],
    ["lenderLoanSnapshotData", { obj: "LenderLoanSnapshotData" }],
    ["lenderLoanAggregatedData", { obj: "LenderLoanAggregatedData" }],
  ],
  LenderPortfolioData: [
    ["lenderPortfolioDataId", S],
    ...LENDER_DATA,
    ["lenderPortfolioSnapshotData", { obj: "LenderPortfolioSnapshotData" }],
    ["lenderPortfolioAggregatedData", { obj: "LenderPortfolioAggregatedData" }],
  ],
  LenderCreditApprovalData: [
    ["lenderCreditApprovalDataId", S],
    ["creditApprovalId", S],
    ...LENDER_DATA,
    ["lenderCreditApprovalSnapshotData", { obj: "LenderCreditApprovalSnapshotData" }],
    ["lenderCreditApprovalAggregatedData", { obj: "LenderCreditApprovalAggregatedData" }],
  ],
  LenderLoanData: [
    ["lenderLoanDataId", S],
    ["loanId", S],
    ...LENDER_DATA,
    ["lenderLoanSnapshotData", { obj: "LenderLoanSnapshotData" }],
    ["lenderLoanAggregatedData", { obj: "LenderLoanAggregatedData" }],
  ],
  LenderPortfolioSnapshotData: [
    ["outstandingPrincipalBalance", D],
    ["outstandingPrincipalBalanceOfCurrentLoans", D],
    ["outstandingPrincipalBalanceOf1to30DaysDelinquentLoans", D],
    ["outstandingPrincipalBalanceOf31to59DaysDelinquentLoans", D],
    ["outstandingPrincipalBalanceOf60to89DaysDelinquentLoans", D],
    ["outstandingPrincipalBalanceOfGT90DaysDelinquentLoans", D],
    ["createdApplicationCount", I],
    ["createdApplicationAmount", D],
    ["receivedApplicationCount", I],
    ["receivedApplicationAmount", D],
    ["approvedApplicationCount", I],
    ["approvedApplicationAmount", D],
    ["confirmedApplicationCount", I],
    ["confirmedApplicationAmount", D],
    ["activeCreditApprovalsWithNoDrawDownsCount", I],
    ["activeCreditApprovalsWithNoDrawDownsAmount", D],
    ["avgAprOfOutstandingPrincipalBalance", D],
    ["avgAprOfOutstandingPrincipalBalanceOfCurrentLoans", D],
    ["avgAprOfOutstandingPrincipalBalanceOf1to30DaysDelinquentLoans", D],
    ["avgAprOfOutstandingPrincipalBalanceOf31to59DaysDelinquentLoans", D],
    ["avgAprOfOutstandingPrincipalBalanceOf60to89DaysDelinquentLoans", D],
    ["avgAprOfOutstandingPrincipalBalanceOfGT90DaysDelinquentLoans", D],
  ],
  LenderPortfolioAggregatedData: [
    ...AGG_DATES,
    ["averageOutstandingPrincipalBalance", D],
    ["averageNumberOfDrawDowns", D],
    ["averageUtilizationPercentage", D],
    ["aggregateRepaidPrincipalAmount", D],
    ["aggregateRepaidInterestAmount", D],
    ["aggregateProcessingFeePaidBySeller", D],
    ["aggregateNetInterestRevenue", D],
    ["aggregateCostOfDebt", D],
    ["aggregateExpectedLoss", D],
    ["aggregateExpectedLossTrueUp", D],
    ["createdApplicationCount", I],
    ["createdApplicationAmount", D],
    ["receivedApplicationCount", I],
    ["receivedApplicationAmount", D],
    ["approvedApplicationCount", I],
    ["approvedApplicationAmount", D],
    ["confirmedApplicationCount", I],
    ["confirmedApplicationAmount", D],
    ["creditApprovalsCreatedWithNoDrawDownsCount", I],
    ["creditApprovalsCreatedWithNoDrawDownsAmount", D],
    ["createdDrawDownCount", I],
    ["createdDrawDownAmount", D],
  ],
  LenderCreditApprovalSnapshotData: [["creditApprovalStatus", E]],
  LenderCreditApprovalAggregatedData: [
    ...AGG_DATES,
    ["averageOutstandingPrincipalBalance", D],
    ["averageNumberOfDrawDowns", D],
    ["averageUtilizationPercentage", D],
    ["aggregateRepaidPrincipalAmount", D],
    ["aggregateRepaidInterestAmount", D],
    ["aggregateProcessingFeePaidBySeller", D],
    ["aggregateOverdueAmount", D],
  ],
  LenderLoanSnapshotData: [
    ["loanStatus", E],
    ["principalAmountDue", D],
    ["interestAmountDue", D],
    ["feeAmountDue", D],
  ],
  LenderLoanAggregatedData: [
    ...AGG_DATES,
    ["averageOutstandingPrincipalBalance", D],
    ["aggregateRepaidPrincipalAmount", D],
    ["aggregateRepaidInterestAmount", D],
    ["aggregateProcessingFeePaidBySeller", D],
    ["aggregateOverdueAmount", D],
    ["aggregateNetInterestRevenue", D],
    ["aggregateCostOfDebt", D],
    ["aggregateExpectedLoss", D],
    ["aggregateExpectedLossTrueUp", D],
  ],
  // Wire-only DTOs.
  VerificationKeyDto: [
    ["encryptedSecretKey", S],
    ["verificationPayload", S],
  ],
  VerificationRequestDto: [
    ["secureHash", S],
    ["verificationPayload", S],
    ["verificationType", S],
  ],
  VerificationResultDto: [["isMatch", "boolean"]],
  RedirectUrlDto: [["redirectUrl", S]],
  PerformanceDataAuthTokenDto: [["authToken", S]],
} satisfies Record<string, Spec[]>;

export type SchemaName = keyof typeof SPECS;
/**
 * Every schema name.
 * @internal
 */
export const schemaNameList: readonly SchemaName[] = Object.freeze(Object.keys(SPECS) as SchemaName[]);

/** Where Java's mappers (AccountLockMapperImpl, LoanRepaymentDetailMapperImpl) send and read a null list as []. */
const EMPTY_LIST_DEFAULT = new Set(["AccountLock.allowedUpdates", "LoanRepaymentDetail.repayments"]);

/** Freezes a kind and the kinds inside it (`{obj}`, `{list}`). */
function frozen(type: FieldType): FieldType {
  if (typeof type === "object" && "list" in type) frozen(type.list);
  return Object.freeze(type);
}

const built = new Map<SchemaName, Schema>();
for (const [name, specs] of Object.entries(SPECS) as [SchemaName, Spec[]][]) {
  const fields: readonly Field[] = Object.freeze(
    specs.map(([n, type, wire]) => {
      const flag = EMPTY_LIST_DEFAULT.has(`${name}.${n}`) ? { emptyListDefault: true as const } : {};
      return Object.freeze({ name: n, wire: wire ?? n, type: frozen(type), ...flag });
    }),
  );
  const byWire = new Map(fields.map((f) => [f.wire, f]));
  built.set(name, Object.freeze({ fields, byWire, names: new Set(specs.map(([n]) => n)) }));
}

/**
 * The schema of a model or DTO. Throws a TypeError for a name that is not a {@link SchemaName}.
 * @internal
 */
export function schema(name: SchemaName): Schema {
  const s = built.get(name);
  if (s === undefined) throw new TypeError(`Unknown schema: ${String(name)}`);
  return s;
}
