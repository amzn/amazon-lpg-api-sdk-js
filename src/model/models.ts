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
 * Client models (Java `com.amazon.lending.model`). Field names are the Java model's. An optional member that is
 * `undefined` (or, from JavaScript, `null`) is omitted on the wire, except the members Java declares as primitives
 * (`int`, `long`), sent as 0 (`0n`) when unset and always present on results, and the two lists documented as sent
 * as `[]`. A JSON `null` member on a result is read as absent; a `null` element of a JSON array is an `undefined`
 * element, which the `X[]` types do not show (sending that list back is a TypeError). Amounts are {@link Decimal};
 * `long` values are `bigint`; timestamps are `Date` (sent as `yyyy-MM-ddTHH:mm:ss.SSSZ`, UTC).
 *
 * Each object the client returns remembers the JSON members the SDK does not model; send the same object back (for
 * example after changing a field in place) and those members are sent too (unlike the Java SDK 1.0.0, which drops
 * them). A spread copy of an object does not carry the unmodelled members of the copied object (nested returned
 * objects keep theirs), and `structuredClone` does not keep `Decimal` values. A result with a `long` member holds a
 * `bigint`, so a plain `JSON.stringify` throws: log it with `JSON.stringify(result, jsonReplacer)` (the package's
 * replacer, src/wire/json.ts), which writes every member: account details and secrets too (see
 * {@link VerificationKey}).
 */
import type { Decimal } from "./decimal.js";
import type {
  AccountLockAllowedUpdates,
  AccountLockStatus,
  ApplicationRejectionCategory,
  ApplicationStatus,
  ApplicationStatusCode,
  BankIdCodeType,
  CreditApprovalStatus,
  DataReportingFrequency,
  LoanStatus,
  OfferStatus,
  OfferType,
  RepaymentStatus,
  TermUnit,
  VerificationType,
} from "./enums.js";

/** Members shared by the main resources. */
export interface ResourceCommon {
  marketplaceCountry?: string;
  productCode?: string;
  partnerCode?: string;
  lastUpdatedBy?: string;
  lastUpdatedOn?: Date;
  /** Java `long`: always sent (0 when unset). */
  version?: bigint;
  apiVersion?: string;
}

export interface AccountLock extends ResourceCommon {
  accountLockId?: string;
  accountTail?: string;
  bankIdCode?: string;
  bankIdCodeType?: BankIdCodeType;
  accountLockStatus?: AccountLockStatus;
  unlockReasonCode?: string;
  /** Sent as `[]` when unset; `[]` on results when the gateway sends none. */
  allowedUpdates?: AccountLockAllowedUpdates[];
}

export interface Application extends ResourceCommon {
  applicationId?: string;
  offerId?: string;
  applicationStatus?: ApplicationStatus;
  details?: ApplicationDetails;
  /**
   * Whether the seller has an active credit approval (a top-level member of the Lending Partner Gateway (LPG)
   * application response). Not modelled by the Java SDK 1.0.0; read, and sent back when set. Whether updates should
   * send it back is an open question.
   */
  isActiveCreditApprovalPresent?: boolean;
}

export interface ApplicationDetails {
  accountLockId?: string;
  offerTerm?: number;
  offerTermUnit?: string;
  offerMinApr?: Decimal;
  offerMaxApr?: Decimal;
  offerMinInterest?: Decimal;
  offerMaxInterest?: Decimal;
  offerMinRepaymentRate?: Decimal;
  offerMaxRepaymentRate?: Decimal;
  offerMinAmount?: Decimal;
  offerMaxAmount?: Decimal;
  requestTerm?: number;
  requestTermUnit?: string;
  requestApr?: Decimal;
  requestInterest?: Decimal;
  requestRepaymentRate?: Decimal;
  requestAmount?: Decimal;
  approvedTerm?: number;
  approvedTermUnit?: string;
  approvedApr?: Decimal;
  approvedInterest?: Decimal;
  approvedRepaymentRate?: Decimal;
  approvedAmount?: Decimal;
  accountLockRequired?: boolean;
  accountChangeRequired?: boolean;
  currency?: string;
  rejectionCategory?: ApplicationRejectionCategory;
  /**
   * An abandon code when the application is ABANDONED, or a rejection code of `rejectionCategory` when it is
   * REJECTED. On results it is set only in those two cases (as in Java).
   */
  statusReasonCode?: ApplicationStatusCode;
  createdOn?: Date;
  receivedOn?: Date;
  approvedOn?: Date;
  approvedWithPendingSellerActionOn?: Date;
  rejectedOn?: Date;
  abandonedOn?: Date;
  confirmedOn?: Date;
  closedOn?: Date;
  automatedRepaymentsEnabled?: boolean;
}

export interface CreditApproval extends ResourceCommon {
  creditApprovalId?: string;
  applicationId?: string;
  creditApprovalStatus?: CreditApprovalStatus;
  details?: CreditApprovalDetails;
}

export interface CreditApprovalDetails {
  term?: number;
  termUnit?: string;
  apr?: Decimal;
  interest?: Decimal;
  repaymentRate?: Decimal;
  amount?: Decimal;
  currency?: string;
  processingFee?: Decimal;
}

export interface Loan extends ResourceCommon {
  loanId?: string;
  creditApprovalId?: string;
  loanStatus?: LoanStatus;
  idempotencyKey?: string;
  details?: LoanDetails;
}

export interface LoanDetails {
  term?: number;
  termUnit?: string;
  apr?: Decimal;
  interest?: Decimal;
  repaymentRate?: Decimal;
  amount?: Decimal;
  currency?: string;
  processingFee?: Decimal;
  totalPrincipalRepaid?: Decimal;
  totalInterestRepaid?: Decimal;
  /** Sent as `totalFeeRepaid` (the one `@Key` rename of a Java DTO field). */
  totalFeesRepaid?: Decimal;
  outstandingPrincipalBalance?: Decimal;
  pastDueAmount?: Decimal;
  pastDuePeriod?: number;
  pastDuePeriodUnit?: string;
  matureOn?: Date;
  createdOn?: Date;
  closedOn?: Date;
  automatedRepaymentsEnabled?: boolean;
}

export interface Offer extends ResourceCommon {
  offerId?: string;
  offerStatus?: OfferStatus;
  details?: OfferDetails;
  offerDataset?: Record<string, string>;
  latestDataset?: Record<string, string>;
  offerCategory?: string;
  partnerOfferId?: string;
}

export interface OfferDetails {
  term?: number;
  termUnit?: string;
  minApr?: Decimal;
  maxApr?: Decimal;
  minInterest?: Decimal;
  maxInterest?: Decimal;
  minRepaymentRate?: Decimal;
  maxRepaymentRate?: Decimal;
  minAmount?: Decimal;
  maxAmount?: Decimal;
  currency?: string;
  heuristicVersion?: string;
  expireOn?: Date;
  automatedRepaymentsRequired?: boolean;
}

export interface CreateOfferAsyncRequest {
  /**
   * Required (Java's model class does not mark it): the Java SDK 1.0.0 client dereferences it in
   * `DefaultLendingPartnerGatewayClient.createOfferAsync`, so a null fails before any request.
   */
  offerType: OfferType;
  marketplaceCountry?: string;
  productCode?: string;
  partnerCode?: string;
  merchantId?: string;
  idempotencyKey?: string;
  referenceCreditApprovalId?: string;
  /**
   * Required (Java's model class does not mark it): the Java SDK 1.0.0 client dereferences it in
   * `DefaultLendingPartnerGatewayClient.createOfferAsync`, so a null fails before any request.
   */
  details: CreateOfferAsyncRequestOfferDetails;
}

export interface CreateOfferAsyncRequestOfferDetails {
  term?: number;
  /**
   * Required (Java's model class does not mark it): the Java SDK 1.0.0 client calls `getTermUnit().name()` in
   * `DefaultLendingPartnerGatewayClient.createOfferAsync`, so a null fails before any request.
   */
  termUnit: TermUnit;
  minApr?: Decimal;
  maxApr?: Decimal;
  minInterest?: Decimal;
  maxInterest?: Decimal;
  minRepaymentRate?: Decimal;
  maxRepaymentRate?: Decimal;
  minAmount?: Decimal;
  maxAmount?: Decimal;
  currency?: string;
  automatedRepaymentsRequired?: boolean;
  /** A Java `String`, sent as given (unlike `OfferDetails.expireOn`, not a Date): the caller chooses the format. */
  expireOn?: string;
}

export interface CreateOfferAsyncResponse {
  responseCode?: string;
  responseMessage?: string;
  requestId?: string;
}

export interface RepaymentSchedule extends ResourceCommon {
  repaymentScheduleId?: string;
  loanId?: string;
  details?: RepaymentScheduleDetails;
}

export interface RepaymentScheduleDetails {
  createdOn?: Date;
  repayments?: Repayment[];
}

export interface Repayment {
  dueOn?: Date;
  totalDueAmount?: Decimal;
  principalDueAmount?: Decimal;
  interestDueAmount?: Decimal;
  feeDueAmount?: Decimal;
  repaymentStatus?: RepaymentStatus;
  paidOn?: Date;
  totalPaidAmount?: Decimal;
  principalPaidAmount?: Decimal;
  interestPaidAmount?: Decimal;
  feePaidAmount?: Decimal;
  /** Sent and read (the Java SDK 1.0.0 drops it in both directions). */
  lastUpdatedOn?: Date;
  lastUpdatedBy?: string;
}

export interface LoanRepaymentDetail {
  loanId?: string;
  /** Sent as `[]` when unset; `[]` on results when the gateway sends none. */
  repayments?: LoanRepayment[];
}

export interface LoanRepayment {
  repaymentId?: string;
  reconciliationId?: string;
  amount?: Decimal;
  timeOfInitiation?: Date;
  /** A free string, not an enum. */
  status?: string;
  currency?: string;
  repaymentScheduleContext?: RepaymentScheduleContext;
}

export interface RepaymentScheduleContext {
  lastUpdatedOn?: Date;
}

export interface RepaymentCalculationMetadata {
  creditApprovalId?: string;
  pointInTime?: PointInTime;
  expectedPayoutDate?: Date;
  /** Java `Long` (epoch value). */
  referenceTime?: bigint;
}

export interface PointInTime {
  baseAmount?: MoneyAmount;
  netPayable?: MoneyAmount;
}

export interface MoneyAmount {
  amount?: Decimal;
  currencyCode?: string;
}

/** Members shared by the lender-data requests. */
export interface LenderDataRequestCommon {
  idempotencyKey?: string;
  marketplaceCountry?: string;
  partnerCode?: string;
  productCode?: string;
  snapshotDate?: Date;
  currencyCode?: string;
  createdBy?: string;
}

export interface CreateLenderPortfolioDataRequest extends LenderDataRequestCommon {
  lenderPortfolioSnapshotData?: LenderPortfolioSnapshotData;
  lenderPortfolioAggregatedData?: LenderPortfolioAggregatedData;
}

export interface CreateLenderCreditApprovalDataRequest extends LenderDataRequestCommon {
  creditApprovalId?: string;
  lenderCreditApprovalSnapshotData?: LenderCreditApprovalSnapshotData;
  lenderCreditApprovalAggregatedData?: LenderCreditApprovalAggregatedData;
}

export interface CreateLenderLoanDataRequest extends LenderDataRequestCommon {
  loanId?: string;
  lenderLoanSnapshotData?: LenderLoanSnapshotData;
  lenderLoanAggregatedData?: LenderLoanAggregatedData;
}

/** Members shared by the lender-data results. */
export interface LenderDataCommon {
  marketplaceCountry?: string;
  partnerCode?: string;
  productCode?: string;
  currencyCode?: string;
  snapshotDate?: Date;
  dataReportingFrequency?: DataReportingFrequency;
  createdOn?: Date;
  createdBy?: string;
  lastUpdatedOn?: Date;
  lastUpdatedBy?: string;
  /** Java `long`: always sent (0 when unset). */
  version?: bigint;
  apiVersion?: string;
}

export interface LenderPortfolioData extends LenderDataCommon {
  lenderPortfolioDataId?: string;
  lenderPortfolioSnapshotData?: LenderPortfolioSnapshotData;
  lenderPortfolioAggregatedData?: LenderPortfolioAggregatedData;
}

export interface LenderCreditApprovalData extends LenderDataCommon {
  lenderCreditApprovalDataId?: string;
  creditApprovalId?: string;
  lenderCreditApprovalSnapshotData?: LenderCreditApprovalSnapshotData;
  lenderCreditApprovalAggregatedData?: LenderCreditApprovalAggregatedData;
}

export interface LenderLoanData extends LenderDataCommon {
  lenderLoanDataId?: string;
  loanId?: string;
  lenderLoanSnapshotData?: LenderLoanSnapshotData;
  lenderLoanAggregatedData?: LenderLoanAggregatedData;
}

export interface LenderPortfolioSnapshotData {
  outstandingPrincipalBalance?: Decimal;
  outstandingPrincipalBalanceOfCurrentLoans?: Decimal;
  outstandingPrincipalBalanceOf1to30DaysDelinquentLoans?: Decimal;
  outstandingPrincipalBalanceOf31to59DaysDelinquentLoans?: Decimal;
  outstandingPrincipalBalanceOf60to89DaysDelinquentLoans?: Decimal;
  outstandingPrincipalBalanceOfGT90DaysDelinquentLoans?: Decimal;
  createdApplicationCount?: number;
  createdApplicationAmount?: Decimal;
  receivedApplicationCount?: number;
  receivedApplicationAmount?: Decimal;
  approvedApplicationCount?: number;
  approvedApplicationAmount?: Decimal;
  confirmedApplicationCount?: number;
  confirmedApplicationAmount?: Decimal;
  activeCreditApprovalsWithNoDrawDownsCount?: number;
  activeCreditApprovalsWithNoDrawDownsAmount?: Decimal;
  avgAprOfOutstandingPrincipalBalance?: Decimal;
  avgAprOfOutstandingPrincipalBalanceOfCurrentLoans?: Decimal;
  avgAprOfOutstandingPrincipalBalanceOf1to30DaysDelinquentLoans?: Decimal;
  avgAprOfOutstandingPrincipalBalanceOf31to59DaysDelinquentLoans?: Decimal;
  avgAprOfOutstandingPrincipalBalanceOf60to89DaysDelinquentLoans?: Decimal;
  avgAprOfOutstandingPrincipalBalanceOfGT90DaysDelinquentLoans?: Decimal;
}

export interface LenderPortfolioAggregatedData {
  aggregationIntervalStartDate?: Date;
  aggregationIntervalEndDate?: Date;
  averageOutstandingPrincipalBalance?: Decimal;
  averageNumberOfDrawDowns?: Decimal;
  averageUtilizationPercentage?: Decimal;
  aggregateRepaidPrincipalAmount?: Decimal;
  aggregateRepaidInterestAmount?: Decimal;
  aggregateProcessingFeePaidBySeller?: Decimal;
  aggregateNetInterestRevenue?: Decimal;
  aggregateCostOfDebt?: Decimal;
  aggregateExpectedLoss?: Decimal;
  aggregateExpectedLossTrueUp?: Decimal;
  createdApplicationCount?: number;
  createdApplicationAmount?: Decimal;
  receivedApplicationCount?: number;
  receivedApplicationAmount?: Decimal;
  approvedApplicationCount?: number;
  approvedApplicationAmount?: Decimal;
  confirmedApplicationCount?: number;
  confirmedApplicationAmount?: Decimal;
  creditApprovalsCreatedWithNoDrawDownsCount?: number;
  creditApprovalsCreatedWithNoDrawDownsAmount?: Decimal;
  createdDrawDownCount?: number;
  createdDrawDownAmount?: Decimal;
}

export interface LenderCreditApprovalSnapshotData {
  creditApprovalStatus?: CreditApprovalStatus;
}

export interface LenderCreditApprovalAggregatedData {
  aggregationIntervalStartDate?: Date;
  aggregationIntervalEndDate?: Date;
  averageOutstandingPrincipalBalance?: Decimal;
  averageNumberOfDrawDowns?: Decimal;
  averageUtilizationPercentage?: Decimal;
  aggregateRepaidPrincipalAmount?: Decimal;
  aggregateRepaidInterestAmount?: Decimal;
  aggregateProcessingFeePaidBySeller?: Decimal;
  aggregateOverdueAmount?: Decimal;
}

export interface LenderLoanSnapshotData {
  loanStatus?: LoanStatus;
  principalAmountDue?: Decimal;
  interestAmountDue?: Decimal;
  feeAmountDue?: Decimal;
}

export interface LenderLoanAggregatedData {
  aggregationIntervalStartDate?: Date;
  aggregationIntervalEndDate?: Date;
  averageOutstandingPrincipalBalance?: Decimal;
  aggregateRepaidPrincipalAmount?: Decimal;
  aggregateRepaidInterestAmount?: Decimal;
  aggregateProcessingFeePaidBySeller?: Decimal;
  aggregateOverdueAmount?: Decimal;
  aggregateNetInterestRevenue?: Decimal;
  aggregateCostOfDebt?: Decimal;
  aggregateExpectedLoss?: Decimal;
  aggregateExpectedLossTrueUp?: Decimal;
}

/**
 * The bank-verification key the client's `getVerificationKey` returns. Both members are secrets: do not log the
 * object.
 */
export interface VerificationKey {
  /** The decrypted secret (standard Base64), the HMAC key for the account number. */
  secretKey?: string;
  verificationPayload?: string;
}

/**
 * Java `VerificationRequest` (the body of the verify calls; wire DTO `VerificationRequestDto`). `secureHash` and
 * `verificationPayload` are secrets: do not log the object.
 */
export interface VerificationRequest {
  secureHash?: string;
  verificationPayload?: string;
  verificationType?: VerificationType;
}

/** Values accepted where the SDK takes a decimal argument (the parameter type of `Decimal.from`). */
export type DecimalInput = Decimal | string | bigint;
