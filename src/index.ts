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
/// <reference types="node" preserve="true" />
/**
 * TypeScript SDK for the Amazon Lending Partner Gateway (LPG), a port of the LPG Java SDK.
 * @packageDocumentation
 */
export { LendingPartnerGatewayClient, formatTimestamp } from "./client/client.js";
export type { ClientConfig, LpgConfig, SecurityConfig } from "./client/client.js";
export type { AwsConfig, CredentialsProvider } from "./aws/credentials.js";
export type { AwsCredentials } from "./aws/signer.js";
export { ApiVersion, LPGEndpoint, Operation, Resource, SDK_VERSION } from "./config/config.js";
export { AWSSigV4Signer, DefaultRoleManager } from "./aws/classes.js";
export type { AWSSigner, RoleManager, SignableRequest } from "./aws/classes.js";
export { LPGRequestHandler } from "./http/lpg-request-handler.js";
export type { HttpMethod, LPGRequestHandlerOptions, RequestHandler } from "./http/lpg-request-handler.js";
export { fromWireJson, toWireJson } from "./wire/model-json.js";
export type { ModelName } from "./wire/model-json.js";
export type { ApiVersionName, LPGEndpointName } from "./config/config.js";
export {
  LPGClientError,
  LPGConflictError,
  LPGCredentialsError,
  LPGEncryptionError,
  LPGError,
  LPGForbiddenError,
  LPGInvalidRequestError,
  LPGInvalidResponseError,
  LPGKeyError,
  LPGNotFoundError,
  LPGPreconditionFailedError,
  LPGRequestError,
  LPGSecurityError,
  LPGServerError,
  LPGServiceError,
  LPGServiceUnavailableError,
  LPGSignatureError,
  LPGThrottledRequestError,
  LPGTransportError,
  LPGUnauthorizedError,
  LPGUnknownError,
  Messages,
  errorForStatus,
} from "./errors/errors.js";
export type {
  LPGCredentialsErrorOptions,
  LPGErrorKind,
  LPGErrorOptions,
  LPGResponseInfo,
  LPGSecurityErrorOptions,
  LPGTransportErrorCode,
  LPGTransportErrorOptions,
} from "./errors/errors.js";
export type { LPGHttpResponse } from "./http/response.js";
export {
  CompositeSecurityKeyProvider,
  FileSecurityKeyProvider,
  StringSecurityKeyProvider,
  defaultKeyId,
} from "./keys/keys.js";
export type { KeyType, SecurityKey, SecurityKeyProvider } from "./keys/keys.js";
export {
  LPGMessageDecrypter,
  LPGMessageEncrypter,
  LPGMessageHandler,
  LPGMessageSignerAndVerifier,
  TkzMessageHandler,
  encryptBankAccountNumber,
} from "./security/message.js";
export type {
  MessageDecrypter,
  MessageEncrypter,
  MessageHandler,
  MessageSignerAndVerifier,
} from "./security/message.js";
export { HashUtils, KeyUtil, secretKeyBytes } from "./security/util.js";
export { Decimal } from "./model/decimal.js";
export * from "./model/enums.js";
export { isKnown } from "./model/is-known.js";
export type * from "./model/models.js";
export { unknownFields } from "./wire/codec.js";
export type { JsonObject, JsonValue } from "./wire/json.js";
export { JsonNumber, jsonReplacer } from "./wire/json.js";
export { fetchTransport } from "./http/transport.js";
export type { Transport, TransportRequest, TransportResponse } from "./http/transport.js";
