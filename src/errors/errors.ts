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
 * Error classes of the Lending Partner Gateway (LPG) SDK. Messages match the Java SDK's exact strings (partners may
 * match on them); unlike Java, HTTP errors keep the real status, 401, 409 and 412 have classes of their own, and 503
 * and 504 are transient as 502 is (README "Differences from Java").
 *
 * Every class has a literal `name` (it survives minification), and `instanceof` also recognises errors from another
 * copy of this package loaded in the same process (ESM and CJS builds side by side, or two versions): instances carry
 * a `Symbol.for("@amazon/amazon-lpg-api-sdk-js/LPGError")` brand listing the names of their class and its registered
 * bases, so a copy that does not know a newer class still recognises the error as its nearest known base.
 */
import { checkHttpStatus, httpResponse, retryAfterOf, sdkResponse, type LPGHttpResponse } from "../http/response.js";
import { brand, readBrand } from "../util/brand.js";
import { printable } from "../util/printable.js";
import { redactCredentials } from "./redact.js";

/** What went wrong, as a stable string (one per class). */
export type LPGErrorKind =
  | "InvalidRequest"
  | "Unauthorized"
  | "Forbidden"
  | "NotFound"
  | "Conflict"
  | "PreconditionFailed"
  | "Throttled"
  | "ServiceError"
  | "ServiceUnavailable"
  | "Unknown"
  | "Transport"
  | "Credentials"
  | "InvalidResponse"
  | "Encryption"
  | "Signature"
  | "Key";

const BRAND = brand("LPGError");
/** An SDK error class, abstract or not. */
type ErrorClass = abstract new (...args: never) => LPGError;
/** Class -> literal name, and back (this copy of the package). */
const NAME_OF = new Map<ErrorClass, string>();
const CLASS_OF = new Map<string, ErrorClass>();

/** How many names are read from the brand of an error from another copy of the package (the deepest class has 5). */
const MAX_BRAND_NAMES = 8;

/**
 * The registered names on `ctor`'s chain, nearest first (only a `Reflect.construct` newTarget from outside the SDK's
 * classes has none).
 */
function brandOf(ctor: ErrorClass): readonly string[] {
  const names: string[] = [];
  for (let c: ErrorClass | null = ctor; c !== null; c = Object.getPrototypeOf(c) as ErrorClass | null) {
    const n = NAME_OF.get(c);
    if (n !== undefined) names.push(n);
  }
  if (names.length === 0) throw new TypeError("Not an SDK error class");
  return Object.freeze(names);
}

/**
 * Base class of every error the SDK throws (argument TypeErrors aside). An error raised after an LPG response arrived
 * (an error HTTP status, a response body or payload that cannot be read, a body over the SDK's size limit, or a
 * malformed redirect URL) carries that response's {@link LPGResponseInfo} and `status`; otherwise they are undefined
 * (on {@link LPGCredentialsError}, `status` and `requestId` come from AWS STS, the credentials service).
 */
export abstract class LPGError extends Error implements LPGResponseInfo {
  override readonly name: string = "LPGError";
  abstract readonly kind: LPGErrorKind;
  /** True when retrying the same call later may succeed. */
  readonly transient: boolean = false;
  // `declare`d: the constructor sets them before a subclass's fields exist, so subclasses `declare` them too (a plain
  // field would reset them to undefined).
  /** The HTTP status of the response, when there was one. */
  declare readonly status: number | undefined;
  declare readonly statusText: string | undefined;
  declare readonly headers: Readonly<Record<string, string>> | undefined;
  declare readonly requestId: string | undefined;
  declare readonly errorType: string | undefined;
  declare readonly retryAfter: number | undefined;
  constructor(message: string, options?: LPGErrorOptions) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    Object.defineProperty(this, BRAND, { value: brandOf(new.target) });
    // Unguarded: subclass fields (kind, an own status) do not exist yet here. A subclass with a status of its own
    // (LPGCredentialsError) never passes a response to super.
    if (options?.response !== undefined) this.#attach(options.response);
  }

  /**
   * Attaches the response this error was raised after (`status` and the {@link LPGResponseInfo} members), unless it
   * already has a status or is a credentials error: its members never mix two sources. The response becomes the
   * cause unless the error has one (then the response's body is not reachable from it). Returns `this`. Not part of
   * the public API: the SDK calls it while rethrowing; it may change in any release.
   * @internal
   */
  attachResponse(response: LPGHttpResponse): this {
    if (this.status !== undefined || this.kind === "Credentials") return this;
    this.#attach(response);
    return this;
  }

  #attach(response: LPGHttpResponse): void {
    const r = sdkResponse(response);
    if (this.cause === undefined)
      Object.defineProperty(this, "cause", { value: r, writable: true, configurable: true });
    const h = r.headers;
    Object.assign(this, {
      status: r.status,
      statusText: r.statusText,
      requestId: h["x-amzn-requestid"],
      errorType: h["x-amzn-errortype"],
      retryAfter: retryAfterOf(h),
    } satisfies Omit<LPGResponseInfo, "headers"> & { status: number });
    // Not enumerable, like `body`: a logged error shows its status and request ID, not every response header.
    Object.defineProperty(this, "headers", { value: h, enumerable: false, writable: false, configurable: false });
  }

  /**
   * `instanceof` that also accepts an error from another copy of this package (dual-package hazard): an `Error` with
   * LPGError's `kind` and `transient`, whose brand's nearest name this copy knows is this class or a subclass of it.
   */
  static [Symbol.hasInstance](value: unknown): boolean {
    if (Function.prototype[Symbol.hasInstance].call(this, value)) return true;
    if (!(value instanceof Error)) return false;
    if (typeof (value as LPGError).kind !== "string" || typeof (value as LPGError).transient !== "boolean")
      return false;
    const names = readBrand(value, BRAND);
    if (!Array.isArray(names)) return false;
    for (const n of names.slice(0, MAX_BRAND_NAMES)) {
      const local = typeof n === "string" ? CLASS_OF.get(n) : undefined;
      if (local !== undefined)
        return local === this || Object.prototype.isPrototypeOf.call(this.prototype, local.prototype);
    }
    return false;
  }
}

// ---------------------------------------------------------------- response metadata on an error

/** Response metadata kept on HTTP errors and on {@link LPGInvalidResponseError}. */
export interface LPGResponseInfo {
  /** Status text as received (may be empty). */
  readonly statusText: string | undefined;
  /**
   * All response headers, lower-case names (a plain object, see {@link LPGHttpResponse.headers}). Not enumerable, so
   * the default `console.log(err)`, `util.inspect` and `JSON.stringify(err)` do not print them.
   */
  readonly headers: Readonly<Record<string, string>> | undefined;
  /**
   * `x-amzn-requestid` (API Gateway's request id, on every response it sends): include it when you contact Amazon
   * Lending support.
   */
  readonly requestId: string | undefined;
  /** `x-amzn-errortype` (API Gateway's error type, e.g. `ForbiddenException`). */
  readonly errorType: string | undefined;
  /**
   * `Retry-After` in seconds (delay-seconds, or an HTTP date as seconds from the response's `Date`), from 0 to 3600
   * (1 hour). The SDK itself never waits on it.
   */
  readonly retryAfter: number | undefined;
}

export interface LPGErrorOptions {
  cause?: unknown;
  /** The HTTP response, when there was one (a hand-built one is normalised as the SDK builds it). */
  response?: LPGHttpResponse;
}

/**
 * `e` with the response attached when it is an SDK error (see {@link LPGError.attachResponse}); anything else as is,
 * including a branded error from a copy without the method (it must not turn into a TypeError while it is rethrown).
 * A hand-built response whose status is not an HTTP status is a TypeError, as in the error constructors; the SDK only
 * passes responses it built.
 * @internal
 */
export function withResponse<E>(e: E, response: LPGHttpResponse): E {
  return e instanceof LPGError && typeof e.attachResponse === "function" ? e.attachResponse(response) : e;
}

// ---------------------------------------------------------------- request errors (local validation and HTTP status)

/**
 * A request the Lending Partner Gateway (LPG) API refused or could not serve. `status` is the HTTP status, or undefined
 * for local refusals. HTTP errors also keep the response: `headers`, `requestId`, `errorType`, `retryAfter`,
 * `statusText`, and the response as `cause` ({@link LPGHttpResponse}). `status` and `body` are the response's when one
 * is given (so they never disagree with its headers), else the arguments (a `status` argument that is not an HTTP
 * status is a TypeError). Build an HTTP error with its response ({@link errorForStatus} does); one built with a status
 * but no response keeps that status as its own, and `withResponse` then leaves it alone. One built with neither (a
 * local refusal, or a success response the SDK cannot use) takes `status` and the metadata from a later `withResponse`,
 * but keeps the body it was built with.
 */
export abstract class LPGRequestError extends LPGError {
  override readonly name: string = "LPGRequestError";
  declare readonly status: number | undefined;
  /**
   * The error response body as received (LPG encrypts success payloads but sends errors as plain JSON, so this is
   * never decrypted). Treat it as sensitive: API Gateway's signature-mismatch 403 quotes the canonical request,
   * including the signed `x-api-key` and `x-amz-security-token` values ({@link errorForStatus} redacts them in
   * `message`, not here). Not enumerable, so the default `console.log(err)`, `util.inspect` and `JSON.stringify(err)`
   * do not print it (`util.inspect` with `showHidden`, `console.log("%o", err)` and `Object.getOwnPropertyNames` still
   * reach it: do not log errors that way).
   */
  declare readonly body: string | undefined;
  /**
   * On a 400 only: LPG's `illegalArguments`, when the body has them as a string array (per the LPG API's documented
   * common error format, `{"message": ..., "illegalArguments": [...]}`). They are the members LPG refused
   * (`details.amount`) or, when an offer breaks the lender's product rules, sentences. Credentials in an entry are
   * redacted as in `message`; then at most the first 100 entries are kept, each cut to 256 characters (UTF-16 code
   * units). Undefined on any other status, even when the body has the member. Read when the error is built: a status
   * attached later by `withResponse` does not add them. Enumerable, unlike `body`: printing them is what helps when
   * debugging a 400.
   */
  readonly illegalArguments: readonly string[] | undefined;
  constructor(message: string, status?: number, body?: string, options?: LPGErrorOptions) {
    super(message, options);
    if (options?.response === undefined && status !== undefined) checkHttpStatus(status);
    this.status = options?.response?.status ?? status;
    const text = options?.response?.body ?? body;
    Object.defineProperty(this, "body", { value: text, enumerable: false, writable: false, configurable: false });
    this.illegalArguments = this.status === 400 && text ? illegalArguments(text) : undefined;
  }
}

/** How many `illegalArguments` entries an error keeps, and how many UTF-16 code units of each. */
const MAX_ILLEGAL_ARGUMENTS = 100;
const MAX_ILLEGAL_ARGUMENT_LENGTH = 256;

/** `s` cut to `max` UTF-16 code units, never between the two halves of a surrogate pair. */
function cut(s: string, max: number): string {
  if (s.length <= max) return s;
  const last = s.charCodeAt(max - 1);
  return s.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/**
 * The body's `illegalArguments` when it is a JSON object holding a string array (redacted and capped as above,
 * frozen); undefined when it has no such list, which is not the same as an empty list.
 */
function illegalArguments(body: string): readonly string[] | undefined {
  try {
    const v: unknown = (JSON.parse(body) as { illegalArguments?: unknown } | null)?.illegalArguments;
    if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) return undefined;
    const kept = v.slice(0, MAX_ILLEGAL_ARGUMENTS) as string[];
    return Object.freeze(kept.map((x) => cut(redactCredentials(x), MAX_ILLEGAL_ARGUMENT_LENGTH)));
  } catch {
    return undefined;
  }
}

/**
 * The 4xx statuses with a class of their own (400, 401, 403, 404, 409, 412, 429) and local refusals.
 * {@link errorForStatus} gives any other 4xx an {@link LPGUnknownError}; Java's mapping differs for 401, 409 and
 * 412 (README "Differences from Java").
 */
export abstract class LPGClientError extends LPGRequestError {
  override readonly name: string = "LPGClientError";
}
/**
 * 500, 502, 503 and 504. {@link errorForStatus} gives any other 5xx an {@link LPGUnknownError}; Java's mapping
 * differs for 503 and 504 (README "Differences from Java"). This is Java's LPGServiceException base: a ported
 * `catch (LPGServiceException e)` is `instanceof LPGServerError` (not {@link LPGServiceError}, the 500 class).
 */
export abstract class LPGServerError extends LPGRequestError {
  override readonly name: string = "LPGServerError";
}

/**
 * 400, or a request refused locally before anything is sent (an invalid resource ID, or a test-only operation called
 * against the production endpoint). Also the base of {@link LPGNotFoundError} (404), whose `kind` is `NotFound`.
 */
export class LPGInvalidRequestError extends LPGClientError {
  override readonly name: string = "LPGInvalidRequestError";
  readonly kind: LPGErrorKind = "InvalidRequest";
}
/** 404. Java reports it as LPGInvalidRequestException, so this extends {@link LPGInvalidRequestError}. */
export class LPGNotFoundError extends LPGInvalidRequestError {
  override readonly name: string = "LPGNotFoundError";
  override readonly kind: LPGErrorKind = "NotFound";
}
/**
 * 401 (for example when LPG rejects the request as a replay of an earlier signed request). Java reports
 * LPGUnknownErrorException.
 */
export class LPGUnauthorizedError extends LPGClientError {
  override readonly name: string = "LPGUnauthorizedError";
  readonly kind: LPGErrorKind = "Unauthorized";
}
/** 403 (API Gateway: bad API key or signature, or no permission). */
export class LPGForbiddenError extends LPGClientError {
  override readonly name: string = "LPGForbiddenError";
  readonly kind: LPGErrorKind = "Forbidden";
}
/** 409. Java reports LPGUnknownErrorException. */
export class LPGConflictError extends LPGClientError {
  override readonly name: string = "LPGConflictError";
  readonly kind: LPGErrorKind = "Conflict";
}
/** 412. Java reports LPGUnknownErrorException. */
export class LPGPreconditionFailedError extends LPGClientError {
  override readonly name: string = "LPGPreconditionFailedError";
  readonly kind: LPGErrorKind = "PreconditionFailed";
}
/** 429. Transient: retry with backoff (see `retryAfter`). */
export class LPGThrottledRequestError extends LPGClientError {
  override readonly name: string = "LPGThrottledRequestError";
  readonly kind: LPGErrorKind = "Throttled";
  override readonly transient: boolean = true;
}
/**
 * 500 only (Java's LPGNonTransientServiceException). To catch every 5xx class, including the transient 502, 503 and
 * 504, use {@link LPGServerError}.
 */
export class LPGServiceError extends LPGServerError {
  override readonly name: string = "LPGServiceError";
  readonly kind: LPGErrorKind = "ServiceError";
}
/**
 * 502, 503, 504. Transient. Java's LPGTransientServiceException is 502 only (Java reports 503 and 504 as
 * LPGUnknownErrorException).
 */
export class LPGServiceUnavailableError extends LPGServerError {
  override readonly name: string = "LPGServiceUnavailableError";
  readonly kind: LPGErrorKind = "ServiceUnavailable";
  override readonly transient: boolean = true;
}
/**
 * Any other non-2xx status (3xx not followed, 418, 501, ...), or a success response the SDK cannot use (a malformed
 * redirect URL). Neither a client nor a server error, as Java's LPGUnknownErrorException.
 */
export class LPGUnknownError extends LPGRequestError {
  override readonly name: string = "LPGUnknownError";
  readonly kind: LPGErrorKind = "Unknown";
}

// ---------------------------------------------------------------- other failures

/**
 * {@link LPGTransportError.code}. Open: `string & NonNullable<unknown>` (the `string & {}` idiom) keeps completion for
 * the known codes. Each is set from the code Node or the AWS SDK reported; `ETIMEDOUT_CONNECT`, `ETIMEDOUT_READ` and
 * `EPROXY` are the SDK's own names:
 * - `ETIMEDOUT_CONNECT`: no connection (or TLS handshake) within the time limit, so nothing was sent;
 * - `ETIMEDOUT_READ`: the response did not complete within the time limit, usually on an open connection; with a
 *   request timeout under undici's 10 s connect timeout a hung connect is reported this way too, so check
 *   `requestMayHaveBeenProcessed` rather than the code before retrying;
 * - `ECONNRESET`: the connection was reset or closed: Node's `ECONNRESET` and `EPIPE`, undici's `UND_ERR_SOCKET`, and
 *   a TLS record that failed its integrity check or has an invalid type (`ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC`,
 *   `ERR_SSL_BAD_RECORD_TYPE`; the original code stays on the `cause` chain);
 * - `ECONNREFUSED`, `ENOTFOUND`: as Node reports them (refused; host name not resolved);
 * - `EPROXY`: the HTTPS proxy refused or could not open the tunnel (CONNECT).
 * Any other TLS failure keeps its TLS code (`CERT_HAS_EXPIRED`, `ERR_TLS_CERT_ALTNAME_INVALID`, ...); another network
 * code is reported as it is.
 */
export type LPGTransportErrorCode =
  | ("ETIMEDOUT_CONNECT" | "ETIMEDOUT_READ" | "ECONNRESET" | "ECONNREFUSED" | "ENOTFOUND" | "EPROXY")
  | (string & NonNullable<unknown>);

/** Options of {@link LPGTransportError}. No `response`: a transport failure has no LPG response of its own. */
export interface LPGTransportErrorOptions extends Pick<LPGErrorOptions, "cause"> {
  code?: LPGTransportErrorCode;
  transient?: boolean;
  requestMayHaveBeenProcessed?: boolean;
}

/**
 * The HTTP exchange failed (connection refused or reset, timeout, TLS, proxy). The original error is the `cause`. The
 * SDK's transport builds a message that names the host and port, never the path or headers. Transient for known
 * network failures and timeouts (a TLS handshake timeout and the two TLS record errors reported as `ECONNRESET`
 * included) and for a proxy's 5xx; not for other TLS failures, a proxy's other refusals or unknown errors.
 */
export class LPGTransportError extends LPGError {
  override readonly name: string = "LPGTransportError";
  readonly kind: LPGErrorKind = "Transport";
  override readonly transient: boolean;
  /** What failed, when it can be told: see {@link LPGTransportErrorCode}; undefined otherwise. */
  readonly code: LPGTransportErrorCode | undefined;
  /**
   * False only when the request provably never reached the gateway (a connect-phase failure before any response);
   * true otherwise, so a retry of a non-idempotent call may apply it twice (README "Retrying").
   */
  readonly requestMayHaveBeenProcessed: boolean;
  /** `transient` defaults to false and `requestMayHaveBeenProcessed` to true. */
  constructor(message: string, options?: LPGTransportErrorOptions) {
    super(message, options);
    this.code = options?.code;
    this.transient = options?.transient ?? false;
    this.requestMayHaveBeenProcessed = options?.requestMayHaveBeenProcessed ?? true;
  }

  /**
   * As {@link LPGError}'s, and also needs a boolean `requestMayHaveBeenProcessed`: on an error from another copy
   * without it, the missing (falsy) value would read as "never sent" and invite an unsafe retry.
   */
  static override [Symbol.hasInstance](value: unknown): boolean {
    return (
      LPGError[Symbol.hasInstance].call(this, value) &&
      typeof (value as LPGTransportError).requestMayHaveBeenProcessed === "boolean"
    );
  }
}

/** Options of {@link LPGCredentialsError}. No `response`: no LPG request was sent. */
export interface LPGCredentialsErrorOptions extends Pick<LPGErrorOptions, "cause"> {
  transient?: boolean;
  errorCode?: string;
  requestId?: string;
}

/**
 * Getting AWS credentials failed (AWS STS refused or could not be reached); no LPG request was sent. The message
 * keeps the STS status, error code and request id. The credentials provider redacts ARNs; credentials are redacted
 * here too, so a message that slips past the provider still hides them. Transient for network errors, timeouts, STS
 * 5xx, 429 and throttling.
 */
export class LPGCredentialsError extends LPGError {
  override readonly name: string = "LPGCredentialsError";
  readonly kind: LPGErrorKind = "Credentials";
  override readonly transient: boolean;
  /** The STS HTTP status, when there was one. */
  declare readonly status: number | undefined;
  /** The STS error code (for example `AccessDenied`, `Throttling`), when there was one. */
  readonly errorCode: string | undefined;
  /** The STS request id, when there was one. */
  declare readonly requestId: string | undefined;
  constructor(message: string, status?: number, options?: LPGCredentialsErrorOptions) {
    // Pass only the cause on: an LPG response must not reach an STS error, even from plain JS (super() cannot check
    // `kind`, which is not set yet).
    super(redactCredentials(message), { cause: options?.cause });
    this.status = status;
    this.transient = options?.transient ?? false;
    this.errorCode = options?.errorCode;
    this.requestId = options?.requestId;
  }
}

/** A success response whose envelope or (decrypted, verified) payload does not fit the expected model, or a body over the size cap. */
export class LPGInvalidResponseError extends LPGError {
  override readonly name: string = "LPGInvalidResponseError";
  readonly kind: LPGErrorKind = "InvalidResponse";
}

/** Options of {@link LPGSecurityError} and its subclasses. */
export interface LPGSecurityErrorOptions extends LPGErrorOptions {
  /** The key ID involved (control characters are escaped on the error). */
  kid?: string | undefined;
}

/**
 * Failures of the JOSE envelope (the signed and encrypted request and response payloads), signatures and keys (Java's
 * LPGSecurityException tree). Never transient.
 */
export abstract class LPGSecurityError extends LPGError {
  override readonly name: string = "LPGSecurityError";
  /** The key ID involved (the `kid` of the JOSE header, control characters escaped), when known. */
  readonly kid: string | undefined;
  constructor(message: string, options?: LPGSecurityErrorOptions) {
    super(message, options);
    // A JOSE header's kid is parsed JSON: a number is converted with String(); anything else that is not a string
    // (null, a boolean, an object or an array) is no key ID (an object's own conversion could throw, and the
    // constructor must not).
    const kid: unknown = options?.kid;
    this.kid = typeof kid === "string" || typeof kid === "number" ? printable(String(kid)) : undefined;
  }
}
/** JWE parse, key lookup, decryption, payload claim. */
export class LPGEncryptionError extends LPGSecurityError {
  override readonly name: string = "LPGEncryptionError";
  readonly kind: LPGErrorKind = "Encryption";
}
/** JWS signing, key lookup or verification. */
export class LPGSignatureError extends LPGSecurityError {
  override readonly name: string = "LPGSignatureError";
  readonly kind: LPGErrorKind = "Signature";
}
/** A key that cannot be loaded (too large, not PKCS#8/SPKI RSA, not found). */
export class LPGKeyError extends LPGSecurityError {
  override readonly name: string = "LPGKeyError";
  readonly kind: LPGErrorKind = "Key";
}

/**
 * Registers SDK error classes under their literal names (the names brands carry). Throws, before registering
 * anything, on a name or class registered twice: a second class under one name would make `instanceof` across copies
 * of the package recognise the wrong class. Not part of the public API: the package entry point does not export it.
 * @internal
 */
export function registerErrorClasses(rows: Iterable<readonly [ErrorClass, string]>): void {
  const list = Array.from(rows, ([c, n]) => [c, n] as const); // each row read once
  const names = new Set<string>();
  const classes = new Map<ErrorClass, string>();
  for (const [c, n] of list) {
    if (CLASS_OF.has(n) || names.has(n)) throw new Error(`SDK error class name registered twice: ${n}`);
    const earlier = NAME_OF.get(c) ?? classes.get(c);
    if (earlier !== undefined) throw new Error(`SDK error class registered twice: as ${earlier} and as ${n}`);
    names.add(n);
    classes.set(c, n);
  }
  for (const [c, n] of list) {
    NAME_OF.set(c, n);
    CLASS_OF.set(n, c);
  }
}

registerErrorClasses([
  [LPGError, "LPGError"],
  [LPGRequestError, "LPGRequestError"],
  [LPGClientError, "LPGClientError"],
  [LPGServerError, "LPGServerError"],
  [LPGInvalidRequestError, "LPGInvalidRequestError"],
  [LPGNotFoundError, "LPGNotFoundError"],
  [LPGUnauthorizedError, "LPGUnauthorizedError"],
  [LPGForbiddenError, "LPGForbiddenError"],
  [LPGConflictError, "LPGConflictError"],
  [LPGPreconditionFailedError, "LPGPreconditionFailedError"],
  [LPGThrottledRequestError, "LPGThrottledRequestError"],
  [LPGServiceError, "LPGServiceError"],
  [LPGServiceUnavailableError, "LPGServiceUnavailableError"],
  [LPGUnknownError, "LPGUnknownError"],
  [LPGTransportError, "LPGTransportError"],
  [LPGCredentialsError, "LPGCredentialsError"],
  [LPGInvalidResponseError, "LPGInvalidResponseError"],
  [LPGSecurityError, "LPGSecurityError"],
  [LPGEncryptionError, "LPGEncryptionError"],
  [LPGSignatureError, "LPGSignatureError"],
  [LPGKeyError, "LPGKeyError"],
]);

/**
 * Exact message strings of the Java SDK 1.0.0, frozen (partners match on them): the constants its tests pin in
 * `tst/com/amazon/lending/testsupport/SdkMessages.java`, and `INVALID_RESOURCE_ID` and `PROD_TEST_ROUTE` from its
 * `DefaultLendingPartnerGatewayClient`. SdkMessages' `TKZ_NO_BANK_ACCOUNT_ENCRYPTION` is not here: only the message
 * handler of the bank account verification flow ("TKZ" in the Java SDK's class names) throws it, with Java's text. The
 * values ending in ": " are prefixes (the algorithm follows), so match those with `message.startsWith(...)`. To test a
 * message against all of them, widen the type first:
 * `(Object.values(Messages) as readonly string[]).includes(err.message)`.
 */
export const Messages = Object.freeze({
  FAILED_TO_ENCRYPT: "Failed to encrypt payload",
  FAILED_TO_DECRYPT: "Failed to decrypt payload",
  FAILED_TO_PARSE_PAYLOAD: "Failed to parse payload",
  FAILED_TO_RETRIEVE_PAYLOAD: "Failed to retrieve payload",
  FAILED_TO_GET_ENCRYPTION_KEY: "Failed to get encryption key",
  FAILED_TO_GET_VERIFICATION_KEY: "Failed to get verification key",
  FAILED_TO_SIGN: "Failed to sign payload",
  FAILED_TO_SIGN_LEGACY: "Failed to sign payload with RSA signature",
  FAILED_TO_VERIFY: "Failed to verify signature",
  INVALID_JWE_ALGORITHM: "Invalid JWE algorithm: ",
  INVALID_ENCRYPTION_METHOD: "Invalid encryption method: ",
  INVALID_JWS_ALGORITHM: "Invalid JWS algorithm: ",
  KEY_TOO_LARGE: "Key exceeds maximum allowed size",
  INVALID_RESOURCE_ID: "Invalid resource ID",
  PROD_TEST_ROUTE: "Invalid endpoint; only non-production endpoints are supported for this API.",
  UNABLE_TO_PERFORM_ENCRYPTION: "Unable to perform encryption",
} as const);

/**
 * Phrases used when the server sent none (Java then prints the bare status; README "Differences from Java"): the
 * statuses the LPG API and API Gateway return, and the redirects the SDK does not follow. Not `node:http` STATUS_CODES,
 * whose phrases differ (`418`); any other status stays bare, as in Java.
 */
const REASONS: Record<number, string> = {
  301: "Moved Permanently",
  302: "Found",
  303: "See Other",
  304: "Not Modified",
  307: "Temporary Redirect",
  308: "Permanent Redirect",
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  409: "Conflict",
  412: "Precondition Failed",
  413: "Payload Too Large",
  418: "I'm a teapot",
  429: "Too Many Requests",
  500: "Internal Server Error",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout",
};

type RequestErrorClass = new (
  message: string,
  status: number,
  body: string,
  options: LPGErrorOptions,
) => LPGRequestError;
const ERROR_FOR_STATUS = new Map<number, RequestErrorClass>([
  [400, LPGInvalidRequestError],
  [401, LPGUnauthorizedError],
  [403, LPGForbiddenError],
  [404, LPGNotFoundError],
  [409, LPGConflictError],
  [412, LPGPreconditionFailedError],
  [429, LPGThrottledRequestError],
  [500, LPGServiceError],
  [502, LPGServiceUnavailableError],
  [503, LPGServiceUnavailableError],
  [504, LPGServiceUnavailableError],
]);

/**
 * Maps a non-2xx response (its body already capped by the transport) to an error. The message is
 * `"<status> <reason>\n<body>"` with credentials redacted (`body` stays raw): the server's reason phrase, else the
 * standard one for the statuses LPG and API Gateway return and for the redirects the SDK does not follow, else none;
 * lines joined with `\n` (as Java on Linux and macOS); the body otherwise verbatim. The Java SDK 1.0.0 message
 * (google-http-client 1.47.1's HttpResponseException) also has a `<METHOD> <url>` line after the status line; this SDK
 * leaves the request URL out on purpose, so a message never holds the path (resource IDs) or the query (README
 * "Differences from Java").
 */
export function errorForStatus(
  status: number,
  statusText: string,
  body: string,
  headers?: Readonly<Record<string, string>>,
): LPGRequestError {
  const reason = statusText || REASONS[status] || "";
  // The whole message, so a reason phrase that quotes credentials is redacted too.
  const message = redactCredentials(`${status}${reason ? " " + reason : ""}${body ? "\n" + body : ""}`);
  const ErrorClass = ERROR_FOR_STATUS.get(status) ?? LPGUnknownError;
  return new ErrorClass(message, status, body, { response: httpResponse(status, statusText, headers, body) });
}
