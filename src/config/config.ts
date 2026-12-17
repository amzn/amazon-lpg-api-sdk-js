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
/** LPG endpoints (Java `LPGEndpoint`): base URL and the SigV4 region of its API Gateway. Frozen, like the Java enum. */
export const LPGEndpoint = Object.freeze({
  NA_PROD: Object.freeze({ url: "https://lending-na.amazonservices.com", region: "us-east-1" }),
  EU_PROD: Object.freeze({ url: "https://lending-eu.amazonservices.com", region: "eu-west-1" }),
  AP_PROD: Object.freeze({ url: "https://lending-fe.amazonservices.com", region: "ap-northeast-1" }),
  NA_TEST: Object.freeze({ url: "https://lending-na-gamma.amazonservices.com", region: "us-east-1" }),
  EU_TEST: Object.freeze({ url: "https://lending-eu-gamma.amazonservices.com", region: "eu-west-1" }),
  AP_TEST: Object.freeze({ url: "https://lending-fe-gamma.amazonservices.com", region: "ap-northeast-1" }),
  NA_BETA: Object.freeze({ url: "https://lending-na-beta.amazonservices.com", region: "us-west-2" }),
} as const);
export type LPGEndpointName = keyof typeof LPGEndpoint;

/** Endpoints on which the Stager `/test` routes are refused (Java DefaultLendingPartnerGatewayClient). */
export const PRODUCTION_ENDPOINTS: readonly LPGEndpointName[] = Object.freeze([
  "NA_PROD",
  "EU_PROD",
  "AP_PROD",
] as const);

/** API versions (Java `ApiVersion`); only the URL segment differs. */
export const ApiVersion = Object.freeze({
  /** @deprecated As in Java: use `V1_1`. */
  V1: "v1",
  V1_1: "v1.1",
} as const);
export type ApiVersionName = keyof typeof ApiVersion;

/** URL resource segments (Java `Resource`). */
export const Resource = Object.freeze({
  OFFER: "offers",
  APPLICATION: "applications",
  ACCOUNT_LOCK: "accountlock",
  CREDIT_APPROVAL: "creditapprovals",
  LOAN: "loans",
  REPAYMENT_SCHEDULE: "repaymentschedules",
  LENDER_PORTFOLIO_DATA: "portfoliodata",
  LENDER_CREDIT_APPROVAL_DATA: "creditapprovaldata",
  LENDER_LOAN_DATA: "loandata",
  LOAN_REPAYMENT_DETAIL: "loanrepaymentdetail",
} as const);

/** URL operation segments (Java `Operation`; note the lower-case "and"). */
export const Operation = Object.freeze({
  VERIFY: "verify",
  REDIRECT: "redirect",
  GENERATE_PERFORMANCE_DATA_AUTH_TOKEN: "generatePerformanceDataAuthToken",
  VERIFY_WITH_LOCK_AND_CONFIRM: "verifyWithLockandConfirm",
  REPAYMENT_CALCULATION_METADATA: "repaymentCalculationMetadata",
} as const);

/** This package's version; sent (unsigned) as `x-amz-lpg-sdk-ver: <version>-js`. Kept in sync with package.json by a test. */
export const SDK_VERSION = "1.0.0";
/** `<version>-js`: LPG's recorder keeps `\d+\.\d+\.\d+(-[A-Za-z0-9.]+)?` (32 characters at most) and logs anything else as `other`. */
export const SDK_VERSION_HEADER_VALUE = `${SDK_VERSION}-js`;
