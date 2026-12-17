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
 * The LPG client (Java `LendingPartnerGatewayClient` / `DefaultLendingPartnerGatewayClient`): Java's method names and
 * overloads, async. Configuration and its checks, `create`/`initialize`, and the call plumbing come first, then one
 * section per LPG resource. At load, the module wraps its own class's single-signature methods to refuse extra
 * arguments (see the end of the file); it touches nothing outside this class.
 */
import { credentialsFor, type AwsConfig } from "../aws/credentials.js";
import {
  ApiVersion,
  LPGEndpoint,
  Operation,
  PRODUCTION_ENDPOINTS,
  Resource,
  type ApiVersionName,
  type LPGEndpointName,
} from "../config/config.js";
import {
  LPGEncryptionError,
  LPGInvalidRequestError,
  LPGKeyError,
  LPGUnknownError,
  Messages,
} from "../errors/errors.js";
import { printable } from "../util/printable.js";
import { ClientRequestHandler, VISIBLE_ASCII } from "../http/request-handler.js";
import { DEFAULT_TIMEOUT_MS, fetchTransport, type Transport } from "../http/transport.js";
import { decryptAndVerify, tkzSignAndEncrypt } from "../jose/envelope.js";
import { CompositeSecurityKeyProvider, requireKey, type SecurityKey, type SecurityKeyProvider } from "../keys/keys.js";
import { Decimal } from "../model/decimal.js";
import {
  VerificationType,
  type ApplicationAbandonCode,
  type ApplicationRejectionCategory,
  type ApplicationRejectionCode,
  type BankIdCodeType,
} from "../model/enums.js";
import type {
  AccountLock,
  Application,
  CreateLenderCreditApprovalDataRequest,
  CreateLenderLoanDataRequest,
  CreateLenderPortfolioDataRequest,
  CreateOfferAsyncRequest,
  CreateOfferAsyncResponse,
  CreditApproval,
  DecimalInput,
  LenderCreditApprovalData,
  LenderLoanData,
  LenderPortfolioData,
  Loan,
  LoanRepaymentDetail,
  Offer,
  Repayment,
  RepaymentCalculationMetadata,
  RepaymentSchedule,
  VerificationKey,
} from "../model/models.js";
import { decodeBase64Java } from "../security/base64.js";
import { hmacSha256Base64 } from "../security/hash.js";
import {
  checkModel,
  decode,
  encode,
  formatDate,
  isModelObject,
  requireKnownEnumArgument,
  requireKnownEnums,
  toBool,
  toDecimal,
  toInt,
} from "../wire/codec.js";
import type { JsonObject, JsonValue } from "../wire/json.js";
import type { SchemaName } from "../wire/schema.js";
import { nonNull, nonNullString } from "../util/non-null.js";
import { baseUrlOverride } from "./base-url-override.js";

/** Key configuration (Java `SecurityConfig`). */
export interface SecurityConfig {
  /** Amazon's signing public key(s): verifies responses. */
  amazonSigningPublicKeyProvider: SecurityKeyProvider;
  /** Amazon's encryption public key: encrypts requests. */
  amazonEncryptionPublicKeyProvider: SecurityKeyProvider;
  /** Key ID of Amazon's encryption key (default: the provider's). */
  defaultAmazonEncryptionKeyId?: string;
  /** Your signing private key: signs requests (PS256). */
  signingPrivateKeyProvider: SecurityKeyProvider;
  /** Key ID of your signing key (default: the provider's); sent as the request JWS `kid`. */
  defaultSigningKeyId?: string;
  /** Your encryption private key: decrypts responses; also signs the bank-verification hash (RS256). */
  encryptionPrivateKeyProvider: SecurityKeyProvider;
  /** Key ID of your encryption key for the bank-verification signature (default: the provider's). */
  defaultEncryptionKeyId?: string;
  /** Standby Amazon signing public key (key rotation). */
  amazonStandbySigningPublicKeyProvider?: SecurityKeyProvider;
  /** Standby encryption private key (key rotation). */
  standbyEncryptionPrivateKeyProvider?: SecurityKeyProvider;
  /** Amazon's verification public key (bank-account verification only). */
  verificationPublicKeyProvider?: SecurityKeyProvider;
  /** Key ID of Amazon's verification key (default: the provider's). */
  verificationPublicKeyId?: string;
}

/** Endpoint configuration (Java `LPGConfig`) plus transport options. */
export interface LpgConfig {
  /** The endpoint's name, e.g. `"NA_TEST"` (not the `LPGEndpoint.NA_TEST` object). */
  endpoint: LPGEndpointName;
  /** The version's name, `"V1_1"` (default; Java's documented version) or `"V1"`. */
  apiVersion?: ApiVersionName;
  /** Replaces the HTTP transport (default: {@link fetchTransport}). */
  transport?: Transport;
  /**
   * Deadline of each HTTP call in milliseconds: an integer from 1 to 2147483647 (default 20000). It bounds the
   * transport call only: the default transport enforces it over the whole call (redirects and body included), and a
   * custom transport must honour it (it is handed on, not raced). An STS refresh has its own 15 s deadline; signing,
   * encryption and decryption are local.
   */
  timeoutMs?: number;
}

export interface ClientConfig {
  security: SecurityConfig;
  aws: AwsConfig;
  lpg: LpgConfig;
}

const JAVA_URL_PROTOCOLS = new Set(["http:", "https:", "ftp:", "file:", "jar:", "mailto:", "jrt:", "jmod:"]);
const RESOURCE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function requireValidResourceId(id: unknown): string {
  if (typeof id !== "string" || !RESOURCE_ID.test(id)) throw new LPGInvalidRequestError(Messages.INVALID_RESOURCE_ID);
  return id;
}

/** `collection[/id][/op]`, the ID checked (Java `resourceUrl`). */
function resourceUrl(collection: string, id: unknown, op: string | undefined, withId: boolean): string {
  return `${collection}${withId ? `/${requireValidResourceId(id)}` : ""}${op ? `/${op}` : ""}`;
}

/** `v` after {@link checkModel} (null and undefined pass through, for the caller's own null handling). */
function asModel<T>(v: T, name: SchemaName): T {
  return v === null || v === undefined ? v : checkModel(v, name);
}

/** An optional BigDecimal argument. */
function dec(v: unknown, name: string): Decimal | undefined {
  return v === null || v === undefined ? undefined : toDecimal(v, name);
}

/** A @NonNull BigDecimal argument. */
function reqDec(v: unknown, name: string): Decimal {
  return toDecimal(nonNull(v, name), name);
}

/** An optional Boolean argument. */
function bool(v: unknown, name: string): boolean | undefined {
  return v === null || v === undefined ? undefined : toBool(v, name);
}

/** A @NonNull Date argument, checked as the codec writes it (a valid Date in the years 1-9999), before any request. */
function reqDate(v: unknown, name: string): Date {
  formatDate(nonNull(v, name), name);
  return v as Date;
}

/**
 * A @NonNull Date argument that Java takes but never sends: a valid Date in any year, as Java takes any
 * `java.util.Date` there. An invalid Date (Java has no Date for it) or a non-Date is a TypeError, before any request.
 */
function unsentDate(value: unknown, name: string): void {
  const date = nonNull(value, name);
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) throw new TypeError(`${name} must be a valid Date`);
}

const INVALID_SECRET = "Invalid verification secret key";
const NO_VERIFICATION_KEY = "No verification public key provider is configured";
/**
 * The verification secret's bytes: standard Base64 as Java's basic decoder reads it (padding optional), not empty;
 * otherwise LPGInvalidRequestError. A key that went through JSON.stringify has `[REDACTED]` there (see
 * getVerificationKey), which gets its own message.
 */
function base64Secret(s: string): Buffer {
  if (s === "[REDACTED]")
    throw new LPGInvalidRequestError(
      `${INVALID_SECRET}: it was serialised with JSON.stringify, which redacts it; pass the key object itself`,
    );
  const b = typeof s === "string" ? decodeBase64Java(s) : undefined;
  if (b === undefined || b.length === 0) throw new LPGInvalidRequestError(INVALID_SECRET);
  return b;
}

const MAX_TIMEOUT_MS = 2 ** 31 - 1;
const LPG_OPTIONS = ["endpoint", "apiVersion", "transport", "timeoutMs"];
const AWS_OPTIONS = [
  "apiKey",
  "credentials",
  "awsAccessKey",
  "awsSecretKey",
  "roleArn",
  "sessionName",
  "stsClientConfig",
];
const REQUIRED_KEYS: readonly string[] = [
  "amazonSigningPublicKeyProvider",
  "amazonEncryptionPublicKeyProvider",
  "signingPrivateKeyProvider",
  "encryptionPrivateKeyProvider",
];
const OPTIONAL_KEYS: readonly string[] = [
  "amazonStandbySigningPublicKeyProvider",
  "standbyEncryptionPrivateKeyProvider",
  "verificationPublicKeyProvider",
];
const SECURITY_OPTIONS = [
  ...REQUIRED_KEYS,
  ...OPTIONAL_KEYS,
  "defaultAmazonEncryptionKeyId",
  "defaultSigningKeyId",
  "defaultEncryptionKeyId",
  "verificationPublicKeyId",
];
/** Java SecurityConfig members Java's client never reads: refused with their own message, so a 1:1 port says why. */
const UNUSED_JAVA_OPTIONS: ReadonlySet<string> = new Set([
  "defaultAmazonSigningKeyId",
  "amazonStandbyEncryptionPublicKeyProvider",
  "defaultAmazonStandbySigningKeyId",
  "defaultAmazonStandbyEncryptionKeyId",
  "defaultStandbyEncryptionKeyId",
]);

/** A misspelt option would be ignored silently (a wrong kid or no role, then a 401/403): every unknown name is a TypeError. */
function onlyOptions(o: unknown, name: string, options: readonly string[]): void {
  if (typeof o !== "object") throw new TypeError(`${name} must be an object`);
  const unknown = Object.keys(o as object).find((k) => !options.includes(k));
  if (unknown !== undefined && UNUSED_JAVA_OPTIONS.has(unknown)) {
    throw new TypeError(`${name}.${unknown} is not used: the Java SDK's client does not read it either; remove it`);
  }
  if (unknown !== undefined)
    throw new TypeError(`${name}.${printable(unknown)} is not an option (${options.join(", ")})`);
}

const INSPECT = Symbol.for("nodejs.util.inspect.custom");
/** Prototype of the objects getVerificationKey returns: the secrets stay readable, but never print. */
const VERIFICATION_KEY_PROTO = Object.freeze(
  Object.create(Object.prototype, {
    toJSON: { value: () => ({ secretKey: "[REDACTED]", verificationPayload: "[REDACTED]" }) },
    [INSPECT]: { value: () => "VerificationKey { secretKey: [REDACTED], verificationPayload: [REDACTED] }" },
    toString: { value: () => "[object VerificationKey]" },
  }),
);

/** Argument kinds of a Java overload: s String, o model object, d BigDecimal, b Boolean, l List, * any (checked later). */
const KIND_NAMES: Record<string, string> = {
  s: "a string",
  o: "an object",
  d: "a Decimal, a decimal string or a bigint",
  b: "a boolean",
  l: "an array",
};
const KINDS: Record<string, (v: unknown) => boolean> = {
  s: (v) => typeof v === "string",
  o: isModelObject,
  // A JS number counts as a decimal here, so that dec() refuses it with its own message.
  d: (v) => v instanceof Decimal || typeof v === "string" || typeof v === "bigint" || typeof v === "number",
  b: (v) => typeof v === "boolean",
  l: (v) => Array.isArray(v),
  "*": () => true,
};

/** The Java overloads of each overloaded method, as argument kinds. */
const OVERLOADS = {
  createApplication: ["o", "s*"],
  receiveApplication: ["s**sdd", "s**sddd"],
  approveApplicationWithPendingSellerAction: ["s**sdd", "s**sddd"],
  approveApplication: ["s**sddbb", "s**sdddbb", "s**sddbbb", "s**sdddbbb"],
  createCreditApproval: ["o", "s*sddsd", "s*sdddsd"],
  createLoan: ["o", "sd**s"],
  createRepaymentSchedule: ["o", "s*l"],
  verifyBankAccount: ["oss", "ss", "osss", "sss"],
  verifyWithLockAndConfirm: ["oss", "ss", "osss", "sss"],
} as const;

/**
 * Java overload resolution at run time: the index in {@link OVERLOADS} of the one overload that
 * the argument count and the non-null argument types select. Where javac would refuse the call, a TypeError: no
 * overload of that arity, a type no overload accepts, or a null/undefined where same-arity overloads differ (javac:
 * "reference to x is ambiguous"). Never guesses.
 */
function overload(method: keyof typeof OVERLOADS, args: ArrayLike<unknown>): number {
  const sigs: readonly string[] = OVERLOADS[method];
  const n = args.length;
  const fit = sigs.flatMap((sig, i) =>
    sig.length === n && [...sig].every((k, p) => args[p] == null || KINDS[k](args[p])) ? [i] : [],
  );
  if (fit.length === 1) return fit[0];
  if (!sigs.some((sig) => sig.length === n)) {
    throw new TypeError(
      `${method}: no overload takes ${n} argument${n === 1 ? "" : "s"} (it takes ${[...new Set(sigs.map((x) => x.length))].join(", ")})`,
    );
  }
  if (fit.length === 0) {
    const same = sigs.filter((sig) => sig.length === n);
    const p = [...same[0]].findIndex((_, q) => args[q] != null && same.every((sig) => !KINDS[sig[q]](args[q])));
    const kinds = [...new Set(same.map((sig) => KIND_NAMES[sig[p]]))].join(" or ");
    throw new TypeError(
      p < 0 ? `${method}: no overload accepts these argument types` : `${method}: argument ${p + 1} must be ${kinds}`,
    );
  }
  const p = [...sigs[fit[0]]].findIndex((k, q) => args[q] == null && fit.some((i) => sigs[i][q] !== k));
  throw new TypeError(
    `${method}: ambiguous call: argument ${p + 1} is ${args[p] === null ? "null" : "undefined"}, where the overloads differ (Java would not compile it)`,
  );
}

interface Ready {
  handler: ClientRequestHandler;
  endpoint: LPGEndpointName;
  base: string;
  version: string;
  /** The bank account verification flow's keys (Java's TkzMessageHandler wiring), loaded and checked at initialize. */
  tkzDecryption: SecurityKeyProvider;
  tkzVerification: SecurityKeyProvider | undefined;
  tkzSigningKey: SecurityKey;
  tkzEncryptionKey: SecurityKey | undefined;
}

export class LendingPartnerGatewayClient {
  #ready: Ready | undefined;

  /** Creates and initializes a client. */
  static async create(config: ClientConfig): Promise<LendingPartnerGatewayClient> {
    const c = new LendingPartnerGatewayClient();
    await c.initialize(config);
    return c;
  }

  /**
   * Loads the keys and stores the configuration. Sends nothing: STS is called on the first request. Amazon's
   * encryption key, your signing and encryption keys and the verification key are loaded here (as Java's initialize
   * does); Amazon's signing keys and the standby keys are looked up by the response's `kid` when a response arrives.
   * @throws LPGKeyError when a key loaded here cannot be loaded (a key file that cannot be read throws the file
   *   system error, as Java's IOException).
   * @throws TypeError for an invalid configuration: an unknown option name in `security`, `aws` or `lpg`, a missing
   *   key provider, endpoint, apiVersion, apiKey, timeoutMs, transport, the credentials options, or `HTTPS_PROXY` on
   *   a Node without `proxyEnv`.
   */
  async initialize(config: ClientConfig): Promise<void> {
    const security = nonNull(config?.security, "securityConfig");
    const aws = nonNull(config?.aws, "awsConfig");
    const lpg = nonNull(config?.lpg, "lpgConfig");
    onlyOptions(config, "config", ["security", "aws", "lpg"]);
    onlyOptions(security, "security", SECURITY_OPTIONS);
    onlyOptions(aws, "aws", AWS_OPTIONS);
    if (typeof lpg === "object" && "baseUrl" in lpg)
      throw new TypeError("lpg.baseUrl is not supported: choose lpg.endpoint");
    onlyOptions(lpg, "lpg", LPG_OPTIONS);
    for (const k of [...REQUIRED_KEYS, ...OPTIONAL_KEYS]) {
      const v = (security as unknown as Record<string, SecurityKeyProvider | null | undefined>)[k];
      if (REQUIRED_KEYS.includes(k) && typeof v?.getKeyById !== "function")
        throw new TypeError(`security.${k} is required (a SecurityKeyProvider)`);
      if (v != null && typeof v.getKeyById !== "function")
        throw new TypeError(`security.${k} must be a SecurityKeyProvider`);
    }
    if (typeof lpg.endpoint !== "string" || !Object.hasOwn(LPGEndpoint, lpg.endpoint)) {
      throw new TypeError(`lpg.endpoint must be one of ${Object.keys(LPGEndpoint).join(", ")}`);
    }
    const endpoint = LPGEndpoint[lpg.endpoint];
    const versionName = lpg.apiVersion ?? "V1_1";
    if (typeof versionName !== "string" || !Object.hasOwn(ApiVersion, versionName)) {
      throw new TypeError(`lpg.apiVersion must be one of ${Object.keys(ApiVersion).join(", ")}`);
    }
    const version = ApiVersion[versionName];
    if (typeof aws.apiKey !== "string" || aws.apiKey === "") throw new TypeError("aws.apiKey is required");
    // Never echo the value: it is a credential.
    if (!VISIBLE_ASCII.test(aws.apiKey))
      throw new TypeError("aws.apiKey contains characters that cannot be sent in a header (visible ASCII only)");
    const timeoutMs = lpg.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (typeof timeoutMs !== "number" || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
      throw new TypeError(`lpg.timeoutMs must be an integer from 1 to ${MAX_TIMEOUT_MS}`);
    }
    const base = baseUrlOverride(lpg) ?? endpoint.url;
    if (lpg.transport !== undefined && typeof lpg.transport !== "function")
      throw new TypeError("lpg.transport must be a function");
    const credentials = credentialsFor(aws); // its option checks before any key is loaded

    // The keys, in the order Java loads them (so the same bad key is reported first).

    const encryptionKey = await requireKey(
      security.amazonEncryptionPublicKeyProvider,
      security.defaultAmazonEncryptionKeyId,
      "public",
      "Amazon encryption key",
    );
    const signingKey = await requireKey(
      security.signingPrivateKeyProvider,
      security.defaultSigningKeyId,
      "private",
      "signing key",
    );
    const decryption = new CompositeSecurityKeyProvider([
      security.encryptionPrivateKeyProvider,
      security.standbyEncryptionPrivateKeyProvider,
    ]);
    const verification = new CompositeSecurityKeyProvider([
      security.amazonSigningPublicKeyProvider,
      security.amazonStandbySigningPublicKeyProvider,
    ]);
    // The bank account verification keys are loaded here, not on the first verification call, as Java's initialize()
    // loads them to build its TkzMessageHandler (DefaultLendingPartnerGatewayClient): a misconfigured key fails
    // initialize, also for a partner who never verifies a bank account.
    const tkzEncryptionKey = security.verificationPublicKeyProvider
      ? await requireKey(
          security.verificationPublicKeyProvider,
          security.verificationPublicKeyId,
          "public",
          "verification key",
        )
      : undefined;
    const tkzSigningKey = await requireKey(
      security.encryptionPrivateKeyProvider,
      security.defaultEncryptionKeyId,
      "private",
      "encryption key",
    );

    const handler = new ClientRequestHandler({
      apiKey: aws.apiKey,
      region: endpoint.region,
      credentials,
      signingKey,
      encryptionKey,
      decryption,
      verification,
      transport: lpg.transport ?? fetchTransport,
      timeoutMs,
    });
    this.#ready = {
      handler,
      endpoint: lpg.endpoint,
      base,
      version,
      tkzDecryption: decryption,
      tkzVerification: security.verificationPublicKeyProvider,
      tkzSigningKey,
      tkzEncryptionKey,
    };
  }

  // ------------------------------------------------------------------------------------------- plumbing

  get #r(): Ready {
    if (!this.#ready) throw new TypeError("LendingPartnerGatewayClient is not initialized; call initialize() first");
    return this.#ready;
  }

  /** `<base>/<version>/<resource>[/<id>][/<op>]`. `withId` checks the ID even when it is undefined (an update of an object without one). */
  #url(resource: string, id?: unknown, op?: string, withId = id !== undefined): string {
    return resourceUrl(`${this.#r.base}/${this.#r.version}/${resource}`, id, op, withId);
  }

  /** `<base>/test/<resource>[/<id>][/<op>]`: the test routes, refused on production endpoints. */
  #testUrl(resource: string, id?: unknown, op?: string): string {
    if (PRODUCTION_ENDPOINTS.includes(this.#r.endpoint)) throw new LPGInvalidRequestError(Messages.PROD_TEST_ROUTE);
    return resourceUrl(`${this.#r.base}/test/${resource}`, id, op, id !== undefined);
  }

  /** One request; the decoded response goes through `then` (errors there carry the response info, as all post-response errors). */
  async #call<T, R = T>(
    method: "GET" | "PUT" | "POST",
    url: string,
    body: JsonObject | undefined,
    response: SchemaName,
    then?: (r: T) => R | Promise<R>,
  ): Promise<R> {
    // decode reads a JSON null as an empty model, as Java (google-http-client reads JSON null as an empty instance).
    return this.#r.handler.call(method, url, body, (json: JsonValue) => {
      const r = decode(json, response) as T;
      return then ? then(r) : (r as unknown as R);
    });
  }

  /**
   * The GET of a composite helper. Its result must hold only enum values the SDK knows, else an
   * LPGInvalidResponseError (with the GET's response) before any write: Java throws on such a GET. The
   * GET-change-write helpers then send back the whole object they read, including members the SDK does not model; the
   * create helpers build a new object from the fields Java's builders copy.
   */
  async #getForWrite<T extends object>(resource: string, id: string, name: SchemaName): Promise<T> {
    return this.#call("GET", this.#url(resource, id), undefined, name, (m: T) => requireKnownEnums(m, name));
  }

  // ------------------------------------------------------------------------------------------- offers

  /** GET /:v/offers/:offerId. */
  async getOffer(offerId: string): Promise<Offer> {
    nonNull(offerId, "offerId");
    return this.#call("GET", this.#url(Resource.OFFER, offerId), undefined, "Offer");
  }

  /** POST /:v/offers/:offerId/generatePerformanceDataAuthToken (empty body); returns the token. */
  async generatePerformanceDataAuthToken(offerId: string): Promise<string | undefined> {
    nonNull(offerId, "offerId");
    const url = this.#url(Resource.OFFER, offerId, Operation.GENERATE_PERFORMANCE_DATA_AUTH_TOKEN);
    return this.#call(
      "POST",
      url,
      undefined,
      "PerformanceDataAuthTokenDto",
      (r: { authToken?: string }) => r.authToken,
    );
  }

  /** Test route: POST /test/offers. Sends the offer's marketplace, product, partner and details. Not on production endpoints. */
  async createOffer(offer: Offer, merchantId: string, idempotencyKey: string): Promise<Offer> {
    checkModel(nonNull(offer, "offer"), "Offer", "offer");
    // The offer's enum members are not sent, but in Java an unknown one cannot be expressed (OfferStatus is an enum).
    if (offer.offerStatus !== undefined && offer.offerStatus !== null)
      requireKnownEnumArgument("offerStatus", offer.offerStatus, "offer.offerStatus");
    nonNull(merchantId, "merchantId");
    nonNull(idempotencyKey, "idempotencyKey");
    const d = checkModel(nonNull(offer.details, "offer.details"), "OfferDetails", "offer.details");
    const request = {
      marketplaceCountry: offer.marketplaceCountry,
      productCode: offer.productCode,
      partnerCode: offer.partnerCode,
      merchantId,
      idempotencyKey,
      details: {
        term: d.term, // a Java int: the codec writes 0 when unset
        termUnit: d.termUnit,
        minRepaymentRate: d.minRepaymentRate,
        maxRepaymentRate: d.maxRepaymentRate,
        minApr: d.minApr,
        maxApr: d.maxApr,
        minInterest: d.minInterest,
        maxInterest: d.maxInterest,
        minAmount: d.minAmount,
        maxAmount: d.maxAmount,
        currency: d.currency,
        expireOn: nonNull(d.expireOn, "offer.details.expireOn"),
        automatedRepaymentsRequired: d.automatedRepaymentsRequired,
      },
    };
    const body = encode(request, "CreateOfferRequest");
    return this.#call("POST", this.#testUrl(Resource.OFFER), body, "Offer");
  }

  /** POST /:v/offers. `offerType`, `details` and `details.termUnit` are required. */
  async createOfferAsync(createOfferRequest: CreateOfferAsyncRequest): Promise<CreateOfferAsyncResponse> {
    const r = checkModel(nonNull(createOfferRequest, "createOfferRequest"), "CreateOfferAsyncRequest");
    nonNull(r.offerType, "createOfferRequest.offerType");
    const d = nonNull(r.details, "createOfferRequest.details");
    nonNull(d.termUnit, "createOfferRequest.details.termUnit");
    const body = encode(r, "CreateOfferAsyncRequest");
    return this.#call("POST", this.#url(Resource.OFFER), body, "CreateOfferAsyncResponse");
  }

  /** Test route: PUT /test/offers/:offerId (empty body). Not on production endpoints. */
  async inquireOffer(offerId: string): Promise<Offer> {
    nonNull(offerId, "offerId");
    return this.#call("PUT", this.#testUrl(Resource.OFFER, offerId), undefined, "Offer");
  }

  /**
   * Test route: GET /test/offers/:offerId/redirect. Not on production endpoints. Any URL `java.net.URL` accepts is
   * returned (`file:` and `jar:` too, as in Java): check the scheme before sending a browser there.
   */
  async getRedirectUrl(offerId: string): Promise<URL> {
    nonNull(offerId, "offerId");
    return this.#call(
      "GET",
      this.#testUrl(Resource.OFFER, offerId, Operation.REDIRECT),
      undefined,
      "RedirectUrlDto",
      (r: { redirectUrl?: string }) => {
        let url: URL;
        try {
          url = new URL(nonNull(r.redirectUrl, "redirectUrl"));
        } catch (e) {
          throw new LPGUnknownError("Invalid redirect URL in the response", undefined, undefined, { cause: e });
        }
        // java.net.URL accepts only the protocols it has handlers for.
        if (!JAVA_URL_PROTOCOLS.has(url.protocol))
          throw new LPGUnknownError("Invalid redirect URL in the response: unknown protocol");
        return url;
      },
    );
  }

  // ------------------------------------------------------------------------------------------- applications

  /** GET /:v/applications/:applicationId. */
  async getApplication(applicationId: string): Promise<Application> {
    nonNull(applicationId, "applicationId");
    return this.#call("GET", this.#url(Resource.APPLICATION, applicationId), undefined, "Application");
  }

  /** POST /:v/applications. */
  createApplication(application: Application): Promise<Application>;
  /** Reads the offer, then creates a CREATED application with the offer's terms. */
  createApplication(offerId: string, createdOn: Date): Promise<Application>;
  async createApplication(...args: unknown[]): Promise<Application> {
    const [a, createdOn] = args as [Application | string, Date];
    if (overload("createApplication", args) === 1) {
      const offerId = nonNull(a as string, "offerId");
      reqDate(createdOn, "createdOn");
      const offer = await this.#getForWrite<Offer>(Resource.OFFER, offerId, "Offer");
      const d = offer.details;
      return this.createApplication({
        marketplaceCountry: offer.marketplaceCountry,
        productCode: offer.productCode,
        partnerCode: offer.partnerCode,
        applicationStatus: "CREATED",
        offerId,
        details: {
          createdOn,
          offerTerm: d?.term,
          offerTermUnit: d?.termUnit,
          offerMinRepaymentRate: d?.minRepaymentRate,
          offerMaxRepaymentRate: d?.maxRepaymentRate,
          offerMinAmount: d?.minAmount,
          offerMaxAmount: d?.maxAmount,
          offerMinApr: d?.minApr,
          offerMaxApr: d?.maxApr,
          offerMinInterest: d?.minInterest,
          offerMaxInterest: d?.maxInterest,
          currency: d?.currency,
        },
      });
    }
    const body = encode(nonNull(a as Application, "application"), "Application");
    return this.#call("POST", this.#url(Resource.APPLICATION), body, "Application");
  }

  /** PUT /:v/applications/:application.applicationId. */
  async updateApplication(application: Application): Promise<Application> {
    // Java reads the ID first (a null application is a plain NullPointerException there): a null gives "Invalid resource ID".
    const url = this.#url(Resource.APPLICATION, asModel(application, "Application")?.applicationId, undefined, true);
    return this.#call("PUT", url, encode(application, "Application"), "Application");
  }

  async #mutateApplication(
    applicationId: string,
    change: (a: Application, d: NonNullable<Application["details"]>) => void,
  ): Promise<Application> {
    const a = await this.#getForWrite<Application>(Resource.APPLICATION, applicationId, "Application");
    const d = (a.details ??= {});
    change(a, d);
    return this.updateApplication(a);
  }

  /** Reads the application, sets RECEIVED and the requested APR terms, and writes it back. */
  receiveApplication(
    applicationId: string,
    receivedOn: Date,
    requestedTerm: number,
    requestedTermUnit: string,
    requestedAmount: DecimalInput,
    requestedApr: DecimalInput,
  ): Promise<Application>;
  /** Reads the application, sets RECEIVED and the requested repayment-rate terms, and writes it back. */
  receiveApplication(
    applicationId: string,
    receivedOn: Date,
    requestedTerm: number,
    requestedTermUnit: string | undefined,
    requestedRepaymentRate: DecimalInput,
    requestedAmount: DecimalInput | undefined,
    requestedInterest: DecimalInput,
  ): Promise<Application>;
  async receiveApplication(...args: unknown[]): Promise<Application> {
    return this.#setRequestedTerms("receiveApplication", "RECEIVED", "receivedOn", args);
  }

  /** Reads the application, sets APPROVED_WITH_PENDING_SELLER_ACTION and the requested APR terms, and writes it back. */
  approveApplicationWithPendingSellerAction(
    applicationId: string,
    approvedWithPendingSellerActionOn: Date,
    requestedTerm: number,
    requestedTermUnit: string,
    requestedAmount: DecimalInput,
    requestedApr: DecimalInput,
  ): Promise<Application>;
  /** Reads the application, sets APPROVED_WITH_PENDING_SELLER_ACTION and the requested repayment-rate terms, and writes it back. */
  approveApplicationWithPendingSellerAction(
    applicationId: string,
    approvedWithPendingSellerActionOn: Date,
    requestedTerm: number,
    requestedTermUnit: string | undefined,
    requestedRepaymentRate: DecimalInput,
    requestedAmount: DecimalInput | undefined,
    requestedInterest: DecimalInput,
  ): Promise<Application>;
  async approveApplicationWithPendingSellerAction(...args: unknown[]): Promise<Application> {
    return this.#setRequestedTerms(
      "approveApplicationWithPendingSellerAction",
      "APPROVED_WITH_PENDING_SELLER_ACTION",
      "approvedWithPendingSellerActionOn",
      args,
    );
  }

  /** Sets the status, its date and the requested terms (overload 0: APR, 1: repayment rate), and writes them back. */
  async #setRequestedTerms(
    method: "receiveApplication" | "approveApplicationWithPendingSellerAction",
    status: "RECEIVED" | "APPROVED_WITH_PENDING_SELLER_ACTION",
    dateName: "receivedOn" | "approvedWithPendingSellerActionOn",
    args: unknown[],
  ): Promise<Application> {
    const [id, on, term, unit, ...rest] = args as [string, Date, number, string | undefined, ...unknown[]];
    const variant = overload(method, args);
    nonNull(id, "applicationId");
    reqDate(on, dateName);
    toInt(term, "requestedTerm");
    const terms =
      variant === 0
        ? {
            requestTermUnit: nonNull(unit, "requestedTermUnit"),
            requestAmount: reqDec(rest[0], "requestedAmount"),
            requestApr: reqDec(rest[1], "requestedApr"),
          }
        : {
            requestTermUnit: unit,
            requestRepaymentRate: reqDec(rest[0], "requestedRepaymentRate"),
            requestAmount: dec(rest[1], "requestedAmount"),
            requestInterest: reqDec(rest[2], "requestedInterest"),
          };
    return this.#mutateApplication(id, (a, d) => {
      a.applicationStatus = status;
      Object.assign(d, { [dateName]: on, requestTerm: term, ...terms });
    });
  }

  /** Reads the application, sets APPROVED with APR terms, and writes it back. */
  approveApplication(
    applicationId: string,
    approvedOn: Date,
    approvedTerm: number,
    approvedTermUnit: string,
    approvedAmount: DecimalInput,
    approvedApr: DecimalInput,
    accountLockRequired: boolean | undefined,
    accountChangeRequired: boolean | undefined,
  ): Promise<Application>;
  /** Reads the application, sets APPROVED with repayment-rate terms, and writes it back. */
  approveApplication(
    applicationId: string,
    approvedOn: Date,
    approvedTerm: number,
    approvedTermUnit: string | undefined,
    approvedRepaymentRate: DecimalInput,
    approvedAmount: DecimalInput,
    approvedInterest: DecimalInput,
    accountLockRequired: boolean | undefined,
    accountChangeRequired: boolean | undefined,
  ): Promise<Application>;
  /**
   * APR terms plus `automatedRepaymentsEnabled`. `accountLockRequired` must be a boolean: it is where this overload
   * and the repayment-rate one (a decimal there) differ, so a null there is ambiguous: a TypeError (javac refuses an untyped null there; a typed `(Boolean) null` has no TypeScript form).
   */
  approveApplication(
    applicationId: string,
    approvedOn: Date,
    approvedTerm: number,
    approvedTermUnit: string,
    approvedAmount: DecimalInput,
    approvedApr: DecimalInput,
    accountLockRequired: boolean,
    accountChangeRequired: boolean | undefined,
    automatedRepaymentsEnabled: boolean | undefined,
  ): Promise<Application>;
  /** Repayment-rate terms plus `automatedRepaymentsEnabled`. */
  approveApplication(
    applicationId: string,
    approvedOn: Date,
    approvedTerm: number,
    approvedTermUnit: string | undefined,
    approvedRepaymentRate: DecimalInput,
    approvedAmount: DecimalInput,
    approvedInterest: DecimalInput,
    accountLockRequired: boolean | undefined,
    accountChangeRequired: boolean | undefined,
    automatedRepaymentsEnabled: boolean | undefined,
  ): Promise<Application>;
  async approveApplication(...args: unknown[]): Promise<Application> {
    const [id, approvedOn, term, unit, ...rest] = args as [string, Date, number, string | undefined, ...unknown[]];
    // 0 APR, 1 repayment rate, 2 APR + automated, 3 repayment rate + automated.
    const variant = overload("approveApplication", args);
    nonNull(id, "applicationId");
    reqDate(approvedOn, "approvedOn");
    toInt(term, "approvedTerm");
    const apr = variant % 2 === 0;
    const terms = apr
      ? {
          approvedTermUnit: nonNull(unit, "approvedTermUnit"),
          approvedAmount: reqDec(rest[0], "approvedAmount"),
          approvedApr: reqDec(rest[1], "approvedApr"),
        }
      : {
          approvedTermUnit: unit,
          approvedRepaymentRate: reqDec(rest[0], "approvedRepaymentRate"),
          approvedAmount: reqDec(rest[1], "approvedAmount"),
          approvedInterest: reqDec(rest[2], "approvedInterest"),
        };
    const [lock, change, automated] = rest.slice(apr ? 2 : 3);
    const flags = {
      accountLockRequired: bool(lock, "accountLockRequired"),
      accountChangeRequired: bool(change, "accountChangeRequired"),
    };
    const automatedRepaymentsEnabled = bool(automated, "automatedRepaymentsEnabled");
    return this.#mutateApplication(id, (a, d) => {
      a.applicationStatus = "APPROVED";
      Object.assign(d, { approvedOn, approvedTerm: term, ...terms, ...flags });
      if (variant >= 2) d.automatedRepaymentsEnabled = automatedRepaymentsEnabled;
    });
  }

  /** Test route: PUT /test/applications/:applicationId (empty body). `confirmedOn` is not sent (as in Java). Not on production endpoints. */
  async confirmApplication(applicationId: string, confirmedOn: Date): Promise<Application> {
    nonNull(applicationId, "applicationId");
    unsentDate(confirmedOn, "confirmedOn");
    return this.#call("PUT", this.#testUrl(Resource.APPLICATION, applicationId), undefined, "Application");
  }

  /** Reads the application, sets REJECTED, the date, category and code, and writes it back. */
  async rejectApplication(
    applicationId: string,
    rejectedOn: Date,
    rejectionCategory: ApplicationRejectionCategory,
    rejectionCode: ApplicationRejectionCode,
  ): Promise<Application> {
    nonNull(applicationId, "applicationId");
    reqDate(rejectedOn, "rejectedOn");
    nonNull(rejectionCategory, "rejectionCategory");
    // The category is a Java enum, so an unknown one is refused before the GET. The code is not checked:
    // Java's ApplicationRejectionCode is an interface (any name() can be passed, and a code of another category too).
    nonNullString(rejectionCode, "rejectionCode");
    requireKnownEnumArgument("rejectionCategory", rejectionCategory, "rejectionCategory");
    return this.#mutateApplication(applicationId, (a, d) => {
      a.applicationStatus = "REJECTED";
      Object.assign(d, { rejectedOn, rejectionCategory, statusReasonCode: rejectionCode });
    });
  }

  /** Reads the application, sets ABANDONED, the date and code, and writes it back. */
  async abandonApplication(
    applicationId: string,
    abandonedOn: Date,
    abandonCode: ApplicationAbandonCode,
  ): Promise<Application> {
    nonNull(applicationId, "applicationId");
    reqDate(abandonedOn, "abandonedOn");
    nonNull(abandonCode, "abandonCode");
    requireKnownEnumArgument("abandonCode", abandonCode, "abandonCode"); // a Java enum: an unknown value cannot be passed
    return this.#mutateApplication(applicationId, (a, d) => {
      a.applicationStatus = "ABANDONED";
      Object.assign(d, { abandonedOn, statusReasonCode: abandonCode });
    });
  }

  /** Test route: PUT /test/accountlock/:applicationId (empty body). Not on production endpoints. */
  async lockAccountAndConfirmApplication(applicationId: string): Promise<Application> {
    nonNull(applicationId, "applicationId");
    return this.#call("PUT", this.#testUrl(Resource.ACCOUNT_LOCK, applicationId), undefined, "Application");
  }

  // ------------------------------------------------------------------------------------------- account locks

  /** GET /:v/accountlock/:accountLockId. */
  async getAccountLock(accountLockId: string): Promise<AccountLock> {
    nonNull(accountLockId, "accountLockId");
    return this.#call("GET", this.#url(Resource.ACCOUNT_LOCK, accountLockId), undefined, "AccountLock");
  }

  /** PUT /:v/accountlock/:accountLock.accountLockId. */
  async updateAccountLock(accountLock: AccountLock): Promise<AccountLock> {
    // As updateApplication: Java reads the ID first, so a null gives "Invalid resource ID".
    const url = this.#url(Resource.ACCOUNT_LOCK, asModel(accountLock, "AccountLock")?.accountLockId, undefined, true);
    return this.#call("PUT", url, encode(accountLock, "AccountLock"), "AccountLock");
  }

  async #mutateLock(accountLockId: string, change: (l: AccountLock) => void): Promise<AccountLock> {
    const l = await this.#getForWrite<AccountLock>(Resource.ACCOUNT_LOCK, accountLockId, "AccountLock");
    change(l);
    return this.updateAccountLock(l);
  }

  /** Reads the lock, sets PARTNER_CONFIRMED, and writes it back. */
  async confirmAccountLock(accountLockId: string): Promise<AccountLock> {
    nonNull(accountLockId, "accountLockId");
    return this.#mutateLock(accountLockId, (l) => void (l.accountLockStatus = "PARTNER_CONFIRMED"));
  }

  /** Reads the lock, sets UNLOCKED and the reason (allowedUpdates unchanged), and writes it back. */
  async removeAccountLock(accountLockId: string, unlockReasonCode: string): Promise<AccountLock> {
    nonNull(accountLockId, "accountLockId");
    nonNull(unlockReasonCode, "unlockReasonCode");
    return this.#mutateLock(accountLockId, (l) =>
      Object.assign(l, { accountLockStatus: "UNLOCKED", unlockReasonCode }),
    );
  }

  /** Reads the lock, sets UNLOCKED, the reason and allowedUpdates [UNLOCK], and writes it back. */
  async unlockAccount(accountLockId: string, unlockReasonCode?: string): Promise<AccountLock> {
    nonNull(accountLockId, "accountLockId");
    return this.#mutateLock(accountLockId, (l) =>
      Object.assign(l, { accountLockStatus: "UNLOCKED", unlockReasonCode, allowedUpdates: ["UNLOCK"] }),
    );
  }

  /** Reads the lock, sets LOCKED and allowedUpdates [RELOCK], and writes it back. */
  async relockAccountLock(accountLockId: string): Promise<AccountLock> {
    nonNull(accountLockId, "accountLockId");
    return this.#mutateLock(accountLockId, (l) =>
      Object.assign(l, { accountLockStatus: "LOCKED", allowedUpdates: ["RELOCK"] }),
    );
  }

  /** Reads the lock, sets LOCKED, allowedUpdates [RELOCK] and the new account, and writes it back. */
  async relockAccount(
    accountLockId: string,
    accountTail: string,
    bankIdCode: string,
    bankIdCodeType: BankIdCodeType,
  ): Promise<AccountLock> {
    nonNull(accountLockId, "accountLockId");
    nonNull(accountTail, "accountTail");
    nonNull(bankIdCode, "bankIdCode");
    nonNull(bankIdCodeType, "bankIdCodeType");
    requireKnownEnumArgument("bankIdCodeType", bankIdCodeType, "bankIdCodeType"); // a Java enum: an unknown value cannot be passed
    return this.#mutateLock(accountLockId, (l) =>
      Object.assign(l, {
        accountLockStatus: "LOCKED",
        allowedUpdates: ["RELOCK"],
        accountTail,
        bankIdCode,
        bankIdCodeType,
      }),
    );
  }

  // ------------------------------------------------------------------------------------------- credit approvals

  /** GET /:v/creditapprovals/:creditApprovalId. */
  async getCreditApproval(creditApprovalId: string): Promise<CreditApproval> {
    nonNull(creditApprovalId, "creditApprovalId");
    return this.#call("GET", this.#url(Resource.CREDIT_APPROVAL, creditApprovalId), undefined, "CreditApproval");
  }

  /** POST /:v/creditapprovals. */
  createCreditApproval(creditApproval: CreditApproval): Promise<CreditApproval>;
  /** Reads the application, then creates an ACTIVE credit approval with APR terms. */
  createCreditApproval(
    applicationId: string,
    term: number,
    termUnit: string,
    apr: DecimalInput,
    amount: DecimalInput,
    currency: string,
    processingFee: DecimalInput | undefined,
  ): Promise<CreditApproval>;
  /** Reads the application, then creates an ACTIVE credit approval with repayment-rate terms. */
  createCreditApproval(
    applicationId: string,
    term: number,
    termUnit: string | undefined,
    repaymentRate: DecimalInput,
    interest: DecimalInput,
    amount: DecimalInput,
    currency: string,
    processingFee: DecimalInput | undefined,
  ): Promise<CreditApproval>;
  async createCreditApproval(...args: unknown[]): Promise<CreditApproval> {
    const [a, term, termUnit, ...rest] = args as [CreditApproval | string, number, string | undefined, ...unknown[]];
    const variant = overload("createCreditApproval", args);
    if (variant === 0) {
      const body = encode(nonNull(a as CreditApproval, "creditApproval"), "CreditApproval");
      return this.#call("POST", this.#url(Resource.CREDIT_APPROVAL), body, "CreditApproval");
    }
    const applicationId = nonNull(a as string, "applicationId");
    toInt(term, "term");
    // Overload 1: APR terms; 2: repayment-rate terms.
    const details: CreditApproval["details"] =
      variant === 1
        ? {
            term,
            termUnit: nonNull(termUnit, "termUnit"),
            apr: reqDec(rest[0], "apr"),
            amount: reqDec(rest[1], "amount"),
            currency: nonNull(rest[2] as string, "currency"),
            processingFee: dec(rest[3], "processingFee"),
          }
        : {
            term,
            termUnit,
            repaymentRate: reqDec(rest[0], "repaymentRate"),
            interest: reqDec(rest[1], "interest"),
            amount: reqDec(rest[2], "amount"),
            currency: nonNull(rest[3] as string, "currency"),
            processingFee: dec(rest[4], "processingFee"),
          };
    const app = await this.#getForWrite<Application>(Resource.APPLICATION, applicationId, "Application");
    return this.createCreditApproval({
      partnerCode: app.partnerCode,
      productCode: app.productCode,
      marketplaceCountry: app.marketplaceCountry,
      applicationId,
      creditApprovalStatus: "ACTIVE",
      details,
    });
  }

  /** PUT /:v/creditapprovals/:creditApproval.creditApprovalId. */
  async updateCreditApproval(creditApproval: CreditApproval): Promise<CreditApproval> {
    checkModel(nonNull(creditApproval, "creditApproval"), "CreditApproval");
    const url = this.#url(Resource.CREDIT_APPROVAL, creditApproval.creditApprovalId, undefined, true);
    return this.#call("PUT", url, encode(creditApproval, "CreditApproval"), "CreditApproval");
  }

  /** Reads the credit approval, sets CLOSED, and writes it back. `closedOn` is not sent (as in Java). */
  async closeCreditApproval(creditApprovalId: string, closedOn: Date): Promise<CreditApproval> {
    nonNull(creditApprovalId, "creditApprovalId");
    unsentDate(closedOn, "closedOn");
    const ca = await this.#getForWrite<CreditApproval>(Resource.CREDIT_APPROVAL, creditApprovalId, "CreditApproval");
    ca.creditApprovalStatus = "CLOSED";
    return this.updateCreditApproval(ca);
  }

  // ------------------------------------------------------------------------------------------- loans

  /** GET /:v/loans/:loanId. */
  async getLoan(loanId: string): Promise<Loan> {
    nonNull(loanId, "loanId");
    return this.#call("GET", this.#url(Resource.LOAN, loanId), undefined, "Loan");
  }

  /** POST /:v/loans. */
  createLoan(loan: Loan): Promise<Loan>;
  /** Reads the credit approval, then creates an ACTIVE loan with its terms, zero totals and the full amount outstanding. */
  createLoan(
    creditApprovalId: string,
    processingFee: DecimalInput,
    createdOn: Date,
    matureOn: Date,
    idempotencyKey: string,
  ): Promise<Loan>;
  async createLoan(...args: unknown[]): Promise<Loan> {
    const [a, processingFee, createdOn, matureOn, idempotencyKey] = args as [
      Loan | string,
      DecimalInput,
      Date,
      Date,
      string,
    ];
    if (overload("createLoan", args) === 0) {
      const body = encode(nonNull(a as Loan, "loan"), "Loan");
      return this.#call("POST", this.#url(Resource.LOAN), body, "Loan");
    }
    const creditApprovalId = nonNull(a as string, "creditApprovalId");
    const fee = reqDec(processingFee, "processingFee");
    reqDate(createdOn, "createdOn");
    reqDate(matureOn, "matureOn");
    nonNull(idempotencyKey, "idempotencyKey");
    const ca = await this.#getForWrite<CreditApproval>(Resource.CREDIT_APPROVAL, creditApprovalId, "CreditApproval");
    const d = ca.details;
    const zero = Decimal.from("0");
    return this.createLoan({
      partnerCode: ca.partnerCode,
      productCode: ca.productCode,
      marketplaceCountry: ca.marketplaceCountry,
      creditApprovalId,
      loanStatus: "ACTIVE",
      idempotencyKey,
      details: {
        term: d?.term,
        termUnit: d?.termUnit,
        repaymentRate: d?.repaymentRate,
        processingFee: fee,
        createdOn,
        matureOn,
        totalPrincipalRepaid: zero,
        totalInterestRepaid: zero,
        totalFeesRepaid: zero,
        pastDueAmount: zero,
        outstandingPrincipalBalance: d?.amount,
        amount: d?.amount,
        apr: d?.apr,
        interest: d?.interest,
        currency: d?.currency,
      },
    });
  }

  /** PUT /:v/loans/:loan.loanId. */
  async updateLoan(loan: Loan): Promise<Loan> {
    checkModel(nonNull(loan, "loan"), "Loan");
    const url = this.#url(Resource.LOAN, loan.loanId, undefined, true);
    return this.#call("PUT", url, encode(loan, "Loan"), "Loan");
  }

  /** Reads the loan, sets CLOSED and `details.closedOn`, and writes it back. */
  async closeLoan(loanId: string, closedOn: Date): Promise<Loan> {
    nonNull(loanId, "loanId");
    reqDate(closedOn, "closedOn");
    const loan = await this.#getForWrite<Loan>(Resource.LOAN, loanId, "Loan");
    loan.loanStatus = "CLOSED";
    (loan.details ??= {}).closedOn = closedOn;
    return this.updateLoan(loan);
  }

  // ------------------------------------------------------------------------------------------- bank verification

  /**
   * GET /:v/applications/:applicationId/verify, then opens the secret key locally (the bank account verification
   * envelope). The returned key's `secretKey` and `verificationPayload` are readable, but `util.inspect`, `console.log`
   * and `JSON.stringify` print `[REDACTED]` (Java `@ToString.Exclude`): a key sent through JSON (e.g. between Lambda or
   * Step Functions states) no longer verifies; keep it in memory or use the overloads without a key. A spread
   * (`{...key}`) or `structuredClone` copies the secrets in plain form.
   */
  async getVerificationKey(applicationId: string): Promise<VerificationKey> {
    nonNull(applicationId, "applicationId");
    const verification = this.#r.tkzVerification;
    if (!verification) throw new LPGKeyError(NO_VERIFICATION_KEY);
    const url = this.#url(Resource.APPLICATION, applicationId, Operation.VERIFY);
    return this.#call(
      "GET",
      url,
      undefined,
      "VerificationKeyDto",
      async (r: { encryptedSecretKey?: string; verificationPayload?: string }) => {
        if (r.encryptedSecretKey === undefined) throw new LPGEncryptionError(Messages.FAILED_TO_PARSE_PAYLOAD);
        const secretKey = await decryptAndVerify(r.encryptedSecretKey, this.#r.tkzDecryption, verification);
        // Readable as properties; util.inspect, console.log and JSON.stringify print [REDACTED] (Java @ToString.Exclude).
        const key: VerificationKey = Object.create(VERIFICATION_KEY_PROTO);
        key.secretKey = secretKey;
        if (r.verificationPayload !== undefined) key.verificationPayload = r.verificationPayload;
        return key;
      },
    );
  }

  async #verify(
    op: string,
    key: VerificationKey,
    applicationId: string,
    hmacContent: string,
    type: VerificationType,
  ): Promise<boolean> {
    const secret = base64Secret(nonNull(key.secretKey, "verificationKey.secretKey"));
    const url = this.#url(Resource.APPLICATION, applicationId, op);
    const encryptionKey = this.#r.tkzEncryptionKey;
    if (!encryptionKey) throw new LPGKeyError(NO_VERIFICATION_KEY);
    const hmac = hmacSha256Base64(secret, hmacContent);
    const secureHash = await tkzSignAndEncrypt(hmac, this.#r.tkzSigningKey, encryptionKey);
    const body = encode(
      { secureHash, verificationPayload: key.verificationPayload, verificationType: type },
      "VerificationRequestDto",
    );
    return this.#call("POST", url, body, "VerificationResultDto", (r: { isMatch?: boolean }) => r.isMatch === true);
  }

  /** POST /:v/applications/:applicationId/verify with the HMAC of the account number. */
  verifyBankAccount(verificationKey: VerificationKey, applicationId: string, accountNumber: string): Promise<boolean>;
  /** Gets the verification key, then verifies the account number. */
  verifyBankAccount(applicationId: string, accountNumber: string): Promise<boolean>;
  /** POST .../verify with the HMAC of `routingNumber::accountNumber`. */
  verifyBankAccount(
    verificationKey: VerificationKey,
    applicationId: string,
    routingNumber: string,
    accountNumber: string,
  ): Promise<boolean>;
  /** Gets the verification key, then verifies routing and account number. */
  verifyBankAccount(applicationId: string, routingNumber: string, accountNumber: string): Promise<boolean>;
  async verifyBankAccount(...args: unknown[]): Promise<boolean> {
    return this.#verifyDispatch("verifyBankAccount", Operation.VERIFY, args);
  }

  /** POST /:v/applications/:applicationId/verifyWithLockandConfirm with the HMAC of the account number. */
  verifyWithLockAndConfirm(
    verificationKey: VerificationKey,
    applicationId: string,
    accountNumber: string,
  ): Promise<boolean>;
  /** Gets the verification key, then verifies, locks and confirms. */
  verifyWithLockAndConfirm(applicationId: string, accountNumber: string): Promise<boolean>;
  /** POST .../verifyWithLockandConfirm with the HMAC of `routingNumber::accountNumber`. */
  verifyWithLockAndConfirm(
    verificationKey: VerificationKey,
    applicationId: string,
    routingNumber: string,
    accountNumber: string,
  ): Promise<boolean>;
  /** Gets the verification key, then verifies routing and account number, locks and confirms. */
  verifyWithLockAndConfirm(applicationId: string, routingNumber: string, accountNumber: string): Promise<boolean>;
  async verifyWithLockAndConfirm(...args: unknown[]): Promise<boolean> {
    return this.#verifyDispatch("verifyWithLockAndConfirm", Operation.VERIFY_WITH_LOCK_AND_CONFIRM, args);
  }

  async #verifyDispatch(
    method: "verifyBankAccount" | "verifyWithLockAndConfirm",
    op: string,
    args: unknown[],
  ): Promise<boolean> {
    // 0 (key, id, account), 1 (id, account), 2 (key, id, routing, account), 3 (id, routing, account).
    const variant = overload(method, args);
    const withKey = variant % 2 === 0;
    const withRouting = variant >= 2;
    const names = [
      ...(withKey ? ["verificationKey"] : []),
      "applicationId",
      ...(withRouting ? ["routingNumber"] : []),
      "accountNumber",
    ];
    const values = names.map((name, i) => nonNull(args[i], name));
    const given = withKey ? (values.shift() as VerificationKey) : undefined;
    const [applicationId, ...numbers] = values as string[];
    const key = given ?? (await this.getVerificationKey(applicationId));
    const type = withRouting
      ? VerificationType.BANK_ACCOUNT_NUMBER_WITH_ROUTING_NUMBER
      : VerificationType.BANK_ACCOUNT_NUMBER;
    // The HMAC input: `routingNumber::accountNumber`, or the account number alone, built as Java builds it
    // (String.format("%s::%s", routingNumber, accountNumber)). As in Java, a `::` inside a number is neither escaped
    // nor refused, so ("12::3", "4") and ("12", "3::4") give the same input.
    return this.#verify(op, key, applicationId, numbers.join("::"), type);
  }

  // ------------------------------------------------------------------------------------------- repayment schedules

  /** POST /:v/repaymentschedules. */
  createRepaymentSchedule(repaymentSchedule: RepaymentSchedule): Promise<RepaymentSchedule>;
  /** Reads the loan, then creates a schedule for it. */
  createRepaymentSchedule(loanId: string, createdOn: Date, repayments: Repayment[]): Promise<RepaymentSchedule>;
  async createRepaymentSchedule(...args: unknown[]): Promise<RepaymentSchedule> {
    const [a, createdOn, repayments] = args as [RepaymentSchedule | string, Date, Repayment[]];
    if (overload("createRepaymentSchedule", args) === 0) {
      const body = encode(nonNull(a as RepaymentSchedule, "repaymentSchedule"), "RepaymentSchedule");
      return this.#call("POST", this.#url(Resource.REPAYMENT_SCHEDULE), body, "RepaymentSchedule");
    }
    const loanId = nonNull(a as string, "loanId");
    nonNull(createdOn, "createdOn");
    nonNull(repayments, "repayments");
    // Encoded once for its checks only (the dates and every repayment), so a bad argument fails before the GET.
    encode({ details: { createdOn, repayments } }, "RepaymentSchedule");
    const loan = await this.#getForWrite<Loan>(Resource.LOAN, loanId, "Loan");
    return this.createRepaymentSchedule({
      partnerCode: loan.partnerCode,
      productCode: loan.productCode,
      marketplaceCountry: loan.marketplaceCountry,
      // From the loan read, not the argument, as in Java (loan.getLoanId()): the GET was for the checked loanId, so the
      // two differ only if LPG returned another loan for it.
      loanId: loan.loanId,
      details: { createdOn, repayments },
    });
  }

  /** PUT /:v/repaymentschedules/:repaymentSchedule.repaymentScheduleId. */
  async updateRepaymentSchedule(repaymentSchedule: RepaymentSchedule): Promise<RepaymentSchedule> {
    checkModel(nonNull(repaymentSchedule, "repaymentSchedule"), "RepaymentSchedule");
    const url = this.#url(Resource.REPAYMENT_SCHEDULE, repaymentSchedule.repaymentScheduleId, undefined, true);
    return this.#call("PUT", url, encode(repaymentSchedule, "RepaymentSchedule"), "RepaymentSchedule");
  }

  /** GET /:v/repaymentschedules/:repaymentScheduleId. */
  async getRepaymentSchedule(repaymentScheduleId: string): Promise<RepaymentSchedule> {
    nonNull(repaymentScheduleId, "repaymentScheduleId");
    return this.#call(
      "GET",
      this.#url(Resource.REPAYMENT_SCHEDULE, repaymentScheduleId),
      undefined,
      "RepaymentSchedule",
    );
  }

  /** GET /:v/loanrepaymentdetail/:loanId. */
  async getLoanRepaymentDetail(loanId: string): Promise<LoanRepaymentDetail> {
    nonNull(loanId, "loanId");
    return this.#call("GET", this.#url(Resource.LOAN_REPAYMENT_DETAIL, loanId), undefined, "LoanRepaymentDetail");
  }

  /** GET /:v/creditapprovals/:creditApprovalId/repaymentCalculationMetadata. */
  async getRepaymentCalculationMetadata(creditApprovalId: string): Promise<RepaymentCalculationMetadata> {
    nonNull(creditApprovalId, "creditApprovalId");
    const url = this.#url(Resource.CREDIT_APPROVAL, creditApprovalId, Operation.REPAYMENT_CALCULATION_METADATA);
    return this.#call("GET", url, undefined, "RepaymentCalculationMetadata");
  }

  // ------------------------------------------------------------------------------------------- lender reporting

  /** POST /:v/portfoliodata. */
  async createLenderPortfolioData(
    createLenderPortfolioDataRequest: CreateLenderPortfolioDataRequest,
  ): Promise<LenderPortfolioData> {
    const body = encode(
      nonNull(createLenderPortfolioDataRequest, "createLenderPortfolioDataRequest"),
      "CreateLenderPortfolioDataRequest",
    );
    return this.#call("POST", this.#url(Resource.LENDER_PORTFOLIO_DATA), body, "LenderPortfolioData");
  }

  /** GET /:v/portfoliodata/:lenderPortfolioDataId. */
  async getLenderPortfolioData(lenderPortfolioDataId: string): Promise<LenderPortfolioData> {
    nonNull(lenderPortfolioDataId, "lenderPortfolioDataId");
    return this.#call(
      "GET",
      this.#url(Resource.LENDER_PORTFOLIO_DATA, lenderPortfolioDataId),
      undefined,
      "LenderPortfolioData",
    );
  }

  /** POST /:v/creditapprovaldata. */
  async createLenderCreditApprovalData(
    createLenderCreditApprovalDataRequest: CreateLenderCreditApprovalDataRequest,
  ): Promise<LenderCreditApprovalData> {
    const body = encode(
      nonNull(createLenderCreditApprovalDataRequest, "createLenderCreditApprovalDataRequest"),
      "CreateLenderCreditApprovalDataRequest",
    );
    return this.#call("POST", this.#url(Resource.LENDER_CREDIT_APPROVAL_DATA), body, "LenderCreditApprovalData");
  }

  /** GET /:v/creditapprovaldata/:lenderCreditApprovalDataId. */
  async getLenderCreditApprovalData(lenderCreditApprovalDataId: string): Promise<LenderCreditApprovalData> {
    nonNull(lenderCreditApprovalDataId, "lenderCreditApprovalDataId");
    return this.#call(
      "GET",
      this.#url(Resource.LENDER_CREDIT_APPROVAL_DATA, lenderCreditApprovalDataId),
      undefined,
      "LenderCreditApprovalData",
    );
  }

  /** POST /:v/loandata. */
  async createLenderLoanData(createLenderLoanDataRequest: CreateLenderLoanDataRequest): Promise<LenderLoanData> {
    const body = encode(
      nonNull(createLenderLoanDataRequest, "createLenderLoanDataRequest"),
      "CreateLenderLoanDataRequest",
    );
    return this.#call("POST", this.#url(Resource.LENDER_LOAN_DATA), body, "LenderLoanData");
  }

  /** GET /:v/loandata/:lenderLoanDataId. */
  async getLenderLoanData(lenderLoanDataId: string): Promise<LenderLoanData> {
    nonNull(lenderLoanDataId, "lenderLoanDataId");
    return this.#call("GET", this.#url(Resource.LENDER_LOAN_DATA, lenderLoanDataId), undefined, "LenderLoanData");
  }
}

// javac refuses extra arguments: so do the single-signature methods (the overloaded ones take `...args` and check
// their own arity; the class itself takes no arguments, so `constructor` is skipped too).
for (const target of [LendingPartnerGatewayClient.prototype, LendingPartnerGatewayClient] as object[]) {
  for (const [name, d] of Object.entries(Object.getOwnPropertyDescriptors(target))) {
    const fn = d.value as ((...a: unknown[]) => Promise<unknown>) | undefined;
    if (typeof fn !== "function" || fn.length === 0) continue;
    const max = fn.length;
    Object.defineProperty(target, name, {
      ...d,
      value: {
        [name](this: unknown, ...args: unknown[]) {
          if (args.length <= max) return fn.apply(this, args);
          return Promise.reject(
            new TypeError(
              `${name}: takes at most ${max} argument${max === 1 ? "" : "s"}, not ${args.length} (Java would not compile it)`,
            ),
          );
        },
      }[name],
    });
  }
}

/** Formats a Date as the SDK sends it (`yyyy-MM-ddTHH:mm:ss.SSSZ`, UTC). */
export const formatTimestamp = (d: Date): string => formatDate(d);
