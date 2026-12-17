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
 * The Java SDK's `com.amazon.lending.aws` classes partners can call directly: {@link AWSSigV4Signer} (signs one HTTP
 * request with SigV4 as the SDK signs LPG requests) and {@link DefaultRoleManager} (assumes a role through STS, with the
 * SDK's STS settings and cache). Java's `Credentials` is {@link AwsCredentials}.
 */
import { credentialsFor, type CredentialsProvider } from "./credentials.js";
import { signRequest, type AwsCredentials } from "./signer.js";
import { nonNull } from "../util/non-null.js";

/** One HTTP request to sign (Java google-http-client `HttpRequest`). `headers` are lower-case and must hold `host`. */
export interface SignableRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}

/**
 * Java `AWSSigner`: the `Authorization` header value for a request. A signer may also set headers on
 * `request.headers` (AWSSigV4Signer sets `x-amz-security-token` and `x-amz-date`); they are sent with the request.
 */
export interface AWSSigner {
  generateSignature(request: SignableRequest, requestDate: Date, serviceName: string): Promise<string>;
}

/** Java `RoleManager`. */
export interface RoleManager {
  assumeRole(roleArn: string, sessionName: string): Promise<AwsCredentials>;
}

/**
 * Java `AWSSigV4Signer`: SigV4 (AWS4-HMAC-SHA256) over the headers `host`, `content-type`, `x-amz-date`,
 * `x-amz-security-token` and `x-api-key` that are present, the raw path, the payload SHA-256 (no
 * `x-amz-content-sha256`). Like Java it sets `x-amz-security-token` on `request.headers` when the session token
 * supplier gives one; unlike Java it also sets `x-amz-date` from `requestDate`, so the header always matches the
 * signature. The suppliers are called on every signature (rotating credentials work).
 */
export class AWSSigV4Signer implements AWSSigner {
  readonly #ak: () => string;
  readonly #sk: () => string;
  readonly #token: () => string | undefined | null;
  readonly #region: () => string;

  constructor(
    accessKeyIdSupplier: () => string,
    secretKeySupplier: () => string,
    sessionKeySupplier: () => string | undefined | null,
    awsRegionSupplier: () => string,
  ) {
    this.#ak = nonNull(accessKeyIdSupplier, "accessKeyIdSupplier");
    this.#sk = nonNull(secretKeySupplier, "secretKeySupplier");
    this.#token = nonNull(sessionKeySupplier, "sessionKeySupplier");
    this.#region = nonNull(awsRegionSupplier, "awsRegionSupplier");
  }

  async generateSignature(request: SignableRequest, requestDate: Date, serviceName: string): Promise<string> {
    nonNull(request, "httpRequest");
    nonNull(requestDate, "requestDate");
    nonNull(serviceName, "serviceName");
    const token = this.#token() ?? undefined;
    if (token !== undefined) request.headers["x-amz-security-token"] = token;
    const signed = await signRequest({
      method: request.method,
      url: request.url,
      headers: request.headers,
      ...(request.body !== undefined ? { body: request.body } : {}),
      credentials: {
        accessKeyId: this.#ak(),
        secretAccessKey: this.#sk(),
        ...(token !== undefined ? { sessionToken: token } : {}),
      },
      region: this.#region(),
      service: serviceName,
      signingDate: requestDate,
    });
    request.headers["x-amz-date"] = signed["x-amz-date"];
    return signed["authorization"];
  }
}

/**
 * Java `DefaultRoleManager`: AssumeRole through the AWS SDK STS client with the client's STS settings (global endpoint,
 * no AWS SDK retries (one re-send of a connection reset before any response, as the JDK does), the 15 s deadline
 * and the proxy handling described on `AwsConfig`), cached until 60 s or less remain. Unlike Java, which returns them,
 * credentials with an empty key, a session token that is not a string, or 60 s or less left are refused (a
 * non-transient LPGCredentialsError, not cached).
 * `baseCredentials` sign the AssumeRole call (Java takes an AWSSigner for that). Unlike Java, which keeps one cache
 * whatever the arguments, the cache is per role ARN and session name, and it keeps one entry per pair for the life
 * of the instance: with a new session name per call, use a new instance (or the client's own `roleArn` option).
 * STS failures are LPGCredentialsError; nulls are refused at construction and call, and an empty or non-string role
 * ARN, or a non-string session name, is a TypeError from the shared STS checks (its message names the client's
 * `aws.roleArn` / `aws.sessionName` options). An empty session name is sent as it is, as Java does (STS refuses it).
 */
export class DefaultRoleManager implements RoleManager {
  readonly #base: AwsCredentials | CredentialsProvider;
  readonly #sts: Record<string, unknown> | undefined;
  readonly #cache = new Map<string, CredentialsProvider>();

  constructor(baseCredentials: AwsCredentials | CredentialsProvider, stsClientConfig?: Record<string, unknown>) {
    this.#base = nonNull(baseCredentials, "baseCredentials");
    this.#sts = stsClientConfig;
  }

  async assumeRole(roleArn: string, sessionName: string): Promise<AwsCredentials> {
    nonNull(roleArn, "roleArn");
    nonNull(sessionName, "sessionName");
    const k = JSON.stringify([roleArn, sessionName]);
    let p = this.#cache.get(k);
    if (!p) {
      // The client's credentials provider, for this role; it does not use the API key, which AwsConfig requires.
      p = credentialsFor({
        apiKey: "-",
        credentials: this.#base,
        roleArn,
        sessionName,
        ...(this.#sts ? { stsClientConfig: this.#sts } : {}),
      });
      this.#cache.set(k, p);
    }
    return p();
  }
}
