# @amazon/amazon-lpg-api-sdk-js

TypeScript SDK for the Amazon Lending Partner Gateway (LPG) API, for lending partners that call LPG from Node.js. It
is a port of the LPG Java SDK,
[Java SDK 1.0.0](https://github.com/amzn/amazon-lpg-api-sdk-java) (tag `v1.0.0`; "Java" in this README means that
release): the same 46 method names and 62 overloads, the same wire format, request signing (AWS Signature Version 4,
"SigV4") and message envelope (a JSON Web Signature, JWS, inside a JSON Web Encryption, JWE). Its behaviour was
checked against the Java SDK; every known difference is listed under "Differences from Java".

- Node.js 24.5 or later (`engines`; the STS proxy support needs `https.Agent({proxyEnv})`, Node 24.5, and the SDK
  refuses to start the STS path behind `HTTPS_PROXY` on an older Node; STS is the AWS Security Token Service, used
  to assume an IAM role). ESM and CommonJS builds with type declarations. The CommonJS build loads `jose` (ESM-only)
  with `import()`, so it works with require(esm) off (Lambda `nodejs24.x`, `--no-experimental-require-module`).
- Runtime dependencies: `jose`, `@smithy/signature-v4`, `@aws-sdk/credential-providers` (loaded only on the STS
  path). SHA-256 for SigV4 is `node:crypto`. The transport is the native `fetch` (exported as `fetchTransport`).
- TypeScript: the declarations reference `@types/node` (an optional peer dependency, any version): install it in
  TypeScript projects.
- No hand-written cryptography. The SDK never logs anything: no headers, keys, tokens or bodies.

## Installation

```
npm install @amazon/amazon-lpg-api-sdk-js            # plus @types/node in TypeScript projects
```

Endpoints (`lpg.endpoint`; the endpoint also sets the SigV4 region and whether the test routes are allowed). The
test routes are the test-only `/test/...` routes (refused on production endpoints).

| Region | Production: name, host | Non-production (test routes allowed): name, host |
|---|---|---|
| us-east-1 | `NA_PROD`, `lending-na.amazonservices.com` | `NA_TEST`, `lending-na-gamma.amazonservices.com` |
| eu-west-1 | `EU_PROD`, `lending-eu.amazonservices.com` | `EU_TEST`, `lending-eu-gamma.amazonservices.com` |
| ap-northeast-1 | `AP_PROD`, `lending-fe.amazonservices.com` | `AP_TEST`, `lending-fe-gamma.amazonservices.com` |
| us-west-2 | none | `NA_BETA`, `lending-na-beta.amazonservices.com` |

Methods (the Java names; composite helpers read, change and write back): offers `getOffer`, `createOfferAsync`,
`generatePerformanceDataAuthToken`; applications `getApplication`, `createApplication`, `updateApplication`,
`receiveApplication`, `approveApplicationWithPendingSellerAction`, `approveApplication`, `rejectApplication`,
`abandonApplication`; bank verification `getVerificationKey`, `verifyBankAccount`, `verifyWithLockAndConfirm`; account
locks `getAccountLock`, `updateAccountLock`, `confirmAccountLock`, `removeAccountLock`, `unlockAccount`,
`relockAccountLock`, `relockAccount`; credit approvals `getCreditApproval`, `createCreditApproval`,
`updateCreditApproval`, `closeCreditApproval`, `getRepaymentCalculationMetadata`; loans `getLoan`, `createLoan`,
`updateLoan`, `closeLoan`; repayments `createRepaymentSchedule`, `updateRepaymentSchedule`, `getRepaymentSchedule`,
`getLoanRepaymentDetail`; lender reporting `create`/`get` `LenderPortfolioData`, `LenderCreditApprovalData`,
`LenderLoanData`; test routes (not on production endpoints) `createOffer`, `inquireOffer`, `getRedirectUrl`, `confirmApplication`,
`lockAccountAndConfirmApplication`; and `initialize`.

## Usage

**Before you start.** From onboarding with Amazon Lending you need:
- an LPG API key (`aws.apiKey`);
- an AWS IAM role that LPG allows (`aws.roleArn`), and AWS credentials that can assume it;
- two RSA key pairs of your own (2048 bits or more), one for signing and one for encryption, and their key IDs;
- Amazon's signing and encryption public keys, and their key IDs;
- for bank account verification only, Amazon's verification public key (`verificationPublicKeyProvider`) and its key ID.

```ts
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import {
  Decimal, FileSecurityKeyProvider, LendingPartnerGatewayClient, type ClientConfig,
} from "@amazon/amazon-lpg-api-sdk-js";

const env = process.env;
const config: ClientConfig = {
  security: {
    amazonSigningPublicKeyProvider: new FileSecurityKeyProvider("amazon-signing.pub.pem", env.LPG_AMAZON_SIGNING_KID!),
    amazonEncryptionPublicKeyProvider: new FileSecurityKeyProvider("amazon-encryption.pub.pem", env.LPG_AMAZON_ENCRYPTION_KID!),
    // Private keys from files (or a secrets store: StringSecurityKeyProvider takes the PEM text).
    signingPrivateKeyProvider: new FileSecurityKeyProvider("partner-signing.key.pem", env.LPG_SIGNING_KID!),
    encryptionPrivateKeyProvider: new FileSecurityKeyProvider("partner-encryption.key.pem", env.LPG_ENCRYPTION_KID!),
    // optional: standby keys (key rotation, below), verificationPublicKeyProvider (bank account verification)
  },
  aws: { apiKey: env.LPG_API_KEY!, credentials: fromNodeProviderChain(), roleArn: env.LPG_ROLE_ARN! },
  // or: aws: { apiKey, awsAccessKey, awsSecretKey, roleArn }   long-term keys that assume roleArn
  // or: aws: { apiKey, credentials: fromNodeProviderChain() }  signs LPG calls with those credentials, no role
  lpg: { endpoint: "NA_TEST" }, // apiVersion defaults to "V1_1"
};

const client = await LendingPartnerGatewayClient.create(config);
// or: const client = new LendingPartnerGatewayClient(); await client.initialize(config);

const app = await client.receiveApplication("app-1", new Date(), 12, "MONTH", Decimal.from("15000"), Decimal.from("0.1250"));
```

- `lpg.endpoint` and `lpg.apiVersion` take names (`"NA_TEST"`, `"V1_1"`), not `LPGEndpoint.NA_TEST` or `ApiVersion.V1_1`.
- `initialize(config)` (or `LendingPartnerGatewayClient.create(config)`) loads the keys and sends nothing. STS is
  called on the first request; credentials are cached and refreshed when 60 s or less remain. These credentials are
  refused, not cached (`LPGCredentialsError`, not transient): an empty access key ID or secret access key, a session
  token that is neither a string nor absent, or an expiration 60 s or less away (Java uses what STS returns).
- **Key rotation.** `amazonStandbySigningPublicKeyProvider` (Amazon's other signing key) and
  `standbyEncryptionPrivateKeyProvider` (your other encryption key) are optional. A response whose `kid` names a
  standby key is verified or decrypted with it; a response without a `kid` uses the active key. Requests are always
  signed with `signingPrivateKeyProvider` and encrypted to `amazonEncryptionPublicKeyProvider`: to rotate those,
  initialize a client with the new configuration.
- Amounts are `Decimal` (string-backed, exact). Decimal arguments also accept a decimal string or a bigint. A JS
  `number` is refused, because it cannot carry exact amounts. `version` and `referenceTime` are `bigint`. Timestamps are `Date`.
  Two pitfalls: `[a, b].sort()` without a comparator sorts Decimals as strings (`10` before `9`), so use
  `sort((x, y) => x.compareTo(y))`; and `JSON.stringify(decimal)` gives a JSON string (`"12.50"`), not a number
  (for models, use `jsonReplacer`, below).
- Keys: PEM PKCS#8 private keys and SPKI public keys only, with an 8 KB limit (key files are read as a stream and
  refused past 8192 bytes). When no key ID is configured, the key ID is the uppercase hex MD5 of the PEM text, as in
  Java. **Set every key ID explicitly**, to the key IDs Amazon Lending gives you, as opaque strings (whatever their
  format: the Java sample's `9SGVuhp0+kfHZ6pCWor5tA==` is one): the default formula changes with line endings or a
  trailing newline. A key ID set on the provider (as above) and one set in `default*KeyId` (Java style) both work;
  the provider answers only for its own ID. With key rotation, set the key ID on each provider: a provider without
  one answers for any `kid`, so the standby provider behind it would never be asked.
- Overloads keep the Java names and are told apart at run time by argument count and type (see "Differences").
- Errors: every SDK error extends `LPGError` and has a literal `name` (it survives minification), `kind` and
  `transient`. HTTP errors (`LPGRequestError`; 4xx extend `LPGClientError`, 5xx `LPGServerError`) also keep the
  response: `status`, `statusText`, `body`, `headers` (lower-case), `requestId` (`x-amzn-RequestId`, which API
  Gateway sends on every response: quote it to Amazon Lending; `x-amz-apigw-id` is another id and stays in `headers`),
  `errorType` (`x-amzn-ErrorType`), `retryAfter` (seconds, 0 to 3600, from `Retry-After`: delay-seconds, or an
  IMF-fixdate HTTP date counted from the response's own `Date` header when it has a readable one, else from now, so a
  skewed local clock does not change it) and the response as `cause`.
  Every error raised after a response arrived (an HTTP status, an envelope that does not open, a payload that does
  not decode, a body over the size cap, a malformed redirect URL; not a custom transport's invalid status) carries that response's `status`, `statusText`,
  `headers`, `requestId`, `errorType` and `retryAfter` on the base `LPGError`, and has it as `cause` when it has no
  other cause (`body` is on `LPGRequestError` only). When the body holds LPG's `illegalArguments` list (a 400 names
  the members LPG refused, e.g. `details.amount`), it is parsed onto the error as `illegalArguments`. Envelope and key
  errors keep Java's exact messages and name the key ID in `kid` (control characters escaped). On
  `LPGCredentialsError`, `status` and `requestId` are STS's; it never carries an LPG response, and its message is
  redacted as below.
  `LPGTransportError` has a `code` (below) and `requestMayHaveBeenProcessed` (see "Retrying"). `instanceof` also works across the ESM and CJS copies of the package in
  one process (and across versions: an error of a class another copy has and this one does not is recognised as its
  nearest base this copy knows), and `Decimal.from` accepts a `Decimal` from the other copy.
- HTTP error messages are `"<status> <reason>\n<body>"`. They leave out the request URL on purpose, so a message never
  holds the path (resource IDs) or query: a documented difference from Java ("Differences from Java", item 33). With
  no reason phrase from the server, this SDK uses the standard one (`403 Forbidden`); Java prints `403`. In the message
  (not in `body`), credential material that API Gateway quotes
  in a signature-mismatch 403 (the canonical request) is redacted: the values of `x-api-key:` and
  `x-amz-security-token:` lines (up to whitespace, a quote, a backslash or a `,`/`&` that starts the next credential
  name; other `&` and `,` inside are redacted too) and `name=` query parameters (up to the next `&name=`),
  `Credential=` and `Signature=` (up to `,` or `&`), also JSON-escaped. Every credential name's value is redacted,
  adjacent ones and one inside another's value too. Redaction is linear at any body size. **`body` stays raw and is sensitive**; it is not enumerable, so
  `console.log(err)` and `JSON.stringify(err)` do not print it. The message keeps the body's own control characters
  and line breaks (Java's format), and `headers` (a frozen plain object, so `headers.constructor` is inherited when
  no such header was sent) keeps every response header as sent, a `location` with user info included.
- `getVerificationKey` returns an object whose `secretKey` and `verificationPayload` are readable properties, but
  print as `[REDACTED]` in `util.inspect`, `console.log` and `JSON.stringify` (Java: `@ToString.Exclude`). So a JSON
  round trip (for example Step Functions state) does **not** carry a usable key: keep the key in process, or copy
  `secretKey` and `verificationPayload` explicitly. A spread (`{...key}`) or `structuredClone` does copy the secrets.
- Models hold `bigint`s (`version`, `referenceTime`), on which plain `JSON.stringify` throws: use
  `JSON.stringify(model, jsonReplacer)` (exported), which writes them as exact JSON numbers (`Decimal`s as strings).
- **Java helper classes**: what Java partners call outside the client is exported under the Java names, on the
  same code as the client: `encryptBankAccountNumber(amazonPublicKey, accountNumber)` (also
  `new LPGMessageEncrypter(key).encryptBankAccountNumber(n)` and the `encryptBankAccountNumber` method of
  `LPGMessageHandler`), `LPGMessageEncrypter`, `LPGMessageDecrypter`, `LPGMessageSignerAndVerifier`,
  `LPGMessageHandler`, `TkzMessageHandler` (TKZ is the Java SDK's name for the bank account verification flow),
  `KeyUtil`, `HashUtils`, `AWSSigV4Signer`, `DefaultRoleManager`, `LPGRequestHandler`,
  `toWireJson` / `fromWireJson` (the DTO mappers plus the JSON writer), `Resource` and `Operation`. Java's `SignedJWT`
  is a JWS compact string, `byte[]` a `Uint8Array`, `Credentials` `AwsCredentials`, a Lombok key builder an object
  `{ keyId, type: "public" | "private", key: KeyObject }` (or `KeyUtil.getKeyById(keyId, pem, type)`), and a DTO class a
  model name (`"Application"`). Every method is async except those of `KeyUtil` and `HashUtils`; `toWireJson`,
  `fromWireJson` and `secretKeyBytes` are synchronous too. Also:
  - Java's interface `RequestHandler` is the exported type `RequestHandler`; `LPGRequestHandler` is one.
  - `AWSSigV4Signer.generateSignature` signs a `content-type` header present on the request as its value
    (`content-type:application/json`). Java's signer, used directly on a google-http-client request, signs it as
    `content-type:[application/json]` (the header's List `toString`), which API Gateway would reject; the client and
    `LPGRequestHandler` set the content type after signing, as Java does, so neither path signs it.
  - `new LPGRequestHandler(messageHandler, awsSigner, apiKey, options)` takes no `HttpExceptionConverter`: a non-2xx
    status is always mapped as the client maps it. `new DefaultRoleManager(...)` takes credentials, not an
    `AWSSigner`. Same capabilities as Java's defaults; custom converters and signers cannot be plugged in there.
    `LPGRequestHandler` refuses a null argument at construction (Java fails on the first request), and before sending
    checks the session token and `Authorization` value the signer set (a `TypeError` when one cannot be sent). Before
    it signs or sends anything, it refuses with a `TypeError` a URL that is neither a string nor a `URL` (a `String`
    object included), a URL with user info, and a URL string that fetch would
    send with another path than written: a `.` or `..` segment (also `%2e`, `%2E`; fetch resolves it, while Java
    sends it as written), a tab, CR, LF or backslash. Blanks and control characters around the string are ignored,
    as `new URL` and Java's `java.net.URL` both trim them.
  - The helpers keep their input exactly, as Java: no trimming of account numbers, payloads or hash input (no Unicode
    normalisation either), an empty key ID stays empty, and `secretKeyBytes` reads Java's strict Base64 (no URL-safe
    alphabet, no surrounding whitespace). `KeyUtil.generatePrivateKey` accepts only RSA PKCS#8.
- **Bank account onboarding**: `await encryptBankAccountNumber(amazonPublicKey, "123456789")` returns the JWE to put
  in the bank account upload file (check the file format with Amazon Lending). `amazonPublicKey` is the RSA public
  key Amazon Lending gives you for it, as PEM text or a `KeyObject`. As Java: RSA-OAEP-256 / A256GCM, header
  `x5t#S256`, `kid`, `enc`, `alg` in that order (the header bytes equal Java's), `kid` = lowercase hex SHA-256 of the
  key's SPKI DER, no `cty`; the account number is sent exactly as given (not trimmed). The key ID Amazon Lending
  gives you is not used (Java ignores it too). Unlike Java, a key under 2048 bits is refused
  (`LPGEncryptionError("Unable to perform encryption")`; "Differences from Java", item 24).
- `lpg.transport` replaces fetch (a function; wrap `fetchTransport` to observe responses). **A wrapper sees
  `TransportRequest.headers`, which hold `authorization`, `x-api-key` and the session token**: never log them, and do
  not keep the request on an error you throw (an `LPGError` thrown by a transport reaches the caller as it is).
  `lpg.timeoutMs` is the deadline of one HTTP call: an integer from 1 to 2147483647 (default 20000). It bounds the
  transport call: `fetchTransport` enforces it over the whole call, redirects and body included; a custom transport
  must honour it. A transport response whose body is not a string is an `LPGInvalidResponseError`.
  There is no `baseUrl` option (Java has only the endpoint enum); `lpg.baseUrl` is refused.
- `aws.apiKey`, the access key ID and the session token must be visible ASCII (no spaces, control or non-ASCII
  characters); otherwise `initialize` (API key) or the first request (access key ID and token, before signing) throws
  a `TypeError` that does not quote the value.

### Enum values

The enum types (`LoanStatus`, `ApplicationStatus`, ...) are open unions: a value this SDK does not know is passed
through as a string ("Differences from Java", item 11). Most are also exported, under the same name, as a frozen list
of their known values. `LoanStatus.includes(loan.loanStatus)` does not compile (TS2345: the list is a literal tuple),
so check a value with `isKnown(list, value)`, a type guard that is false for an unknown value, `null` or `undefined`:

```ts
import { LoanStatus, isKnown } from "@amazon/amazon-lpg-api-sdk-js";

const loan = await client.getLoan("loan-1");
if (isKnown(LoanStatus, loan.loanStatus)) {
  // loan.loanStatus is "ACTIVE" | "OVERDUE" | "CLOSED" | "COLLECTIONS" here
}
```

`isKnown` takes a list; two enums have another shape. `ApplicationRejectionCode` is a frozen object with one list per
category: `isKnown(ApplicationRejectionCode.KYC, code)`, or `Object.values(ApplicationRejectionCode).some((list) =>
isKnown(list, code))` for any category. `VerificationType` is a frozen map from the Java constant name to the wire
value (the client sets it itself): `isKnown(Object.values(VerificationType), value)`.

## Retrying

The SDK never retries LPG calls, except one silent re-send of a GET whose connection was reset or closed before the
response headers arrived, as Java's JDK does ("Differences from Java", item 4; never a POST or PUT). `transient` is
true for 429, 502, 503, 504, known network failures
and timeouts (a TLS handshake timeout included) and a proxy's 5xx; false for other TLS failures, a proxy's other
refusals, other statuses and anything unknown. Before retrying a call that writes, check
`requestMayHaveBeenProcessed` on an `LPGTransportError`. It is false only when the request provably never reached
LPG: a connect-phase failure (connection refused, DNS, connect timeout, a TLS certificate or handshake failure, a
proxy refusal) before any response arrived. It is true after a reset, a read timeout (including a kernel `ETIMEDOUT`
on an open connection), a TLS error after the handshake, and any failure after a redirect response (LPG may have
processed a POST before answering 303/307); LPG may keep working on a request for up to 29 s, the SDK times out at
20 s. A 500, 502 or 504 on a write is an unknown outcome too (504: API Gateway gave up on a backend that may still
finish). An error raised after a 2xx answer to a write (the response envelope or payload cannot be read) means LPG
applied the write: read before retrying. Composite
helpers make 2 calls (GET, then PUT/POST; `createApplication(offerId, ...)` and the other create helpers too), so
they can take up to 2 × `timeoutMs`; a failure of the GET means nothing was written.

```ts
import { LPGError, LPGServerError, LPGThrottledRequestError, LPGTransportError } from "@amazon/amazon-lpg-api-sdk-js";

try {
  await client.createApplication("offer-1", new Date());
} catch (err) {
  if (err instanceof LPGThrottledRequestError) {
    // 429: back off. err.retryAfter is in seconds, usually undefined. Quote err.requestId to Amazon Lending.
  } else if ((err instanceof LPGTransportError && err.requestMayHaveBeenProcessed) || (err instanceof LPGServerError && [500, 502, 504].includes(err.status ?? 0))) {
    // Unknown outcome: createApplication is not idempotent, so read before trying again.
  } else if (err instanceof LPGError && err.transient) {
    // Transient: retry after a backoff, if the table below says the call is safe to retry.
  } else {
    throw err;
  }
}
```

| Calls | Safe to retry after an unknown outcome |
|---|---|
| every `get*`, `verifyBankAccount` | yes (reads; the verify POST only compares a hash) |
| `update*` on applications, credit approvals and loans | yes: a second PUT with a stale `version` gets 409 (`LPGConflictError`); re-read before retrying |
| the composite helpers (read, change, PUT) on applications, credit approvals and loans | yes: a retry re-reads and writes the same target state with the fresh `version` |
| `updateAccountLock`, lock helpers, `updateRepaymentSchedule`, `createRepaymentSchedule` | yes: LPG ignores `version` there and upserts schedules; a repeated relock gets 403 (LPG refuses a relock that is not UNLOCKED), which means the first one was applied |
| `createLoan`, lender data `create*` | with the same `idempotencyKey` only (LPG forwards it downstream; the answer to a duplicate is not documented: treat the outcome as unknown and read the resource before retrying) |
| `createOfferAsync` | with the same `idempotencyKey`: a duplicate is a 400 |
| `createApplication`, `createCreditApproval`, `verifyWithLockAndConfirm`, `generatePerformanceDataAuthToken` | no: read first to see whether the first attempt was applied |
| test routes: `createOffer`, `inquireOffer`, `confirmApplication`, `lockAccountAndConfirmApplication` | no: read first (treat the outcome as unknown and read the resource before retrying) |

- A 429 means the request was throttled, normally without `Retry-After` (`retryAfter` undefined): back off
  yourself. `retryAfter` is capped at 3600 s.
- A **500** `InternalServerError` is not transient. A 409 means a stale `version`: read the resource again.

## Proxies and TLS

- **LPG requests** use the native `fetch`. Node honours `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY` for fetch only when
  `NODE_USE_ENV_PROXY=1` is set (or `node --use-env-proxy`); without it, fetch ignores the proxy variables. For other
  setups, install an undici dispatcher (`npm install undici`, then `setGlobalDispatcher(new ProxyAgent(...))` or
  `EnvHttpProxyAgent`), or pass
  your own `lpg.transport`.
- **STS** (the `roleArn` path) uses the AWS SDK's node:https handler with
  `new https.Agent({proxyEnv: process.env, keepAlive: true})`, so it always honours `HTTPS_PROXY` (or `https_proxy`)
  and `NO_PROXY`, with or without `NODE_USE_ENV_PROXY`. A `stsClientConfig.requestHandler` options object is merged
  over these defaults (an agent you pass replaces the default one and its proxy handling; a handler instance replaces
  them all).
- `NO_PROXY` takes host names and `.suffix` entries (`NO_PROXY=.amazonservices.com` sends LPG direct, STS via the proxy).
- `HTTPS_PROXY` needs a lower-case `http://` or `https://` scheme (`http://host:port`): without one, or with another
  scheme, the STS path refuses to start with a `TypeError` rather than go direct, and Node with `NODE_USE_ENV_PROXY=1`
  refuses to start (`ERR_INVALID_URL`).
- A proxy that refuses the tunnel gives `LPGTransportError` code `EPROXY` (or `LPGCredentialsError` on the STS
  path) with the proxy status in the message, and `requestMayHaveBeenProcessed: false`. A 4xx refusal (407, 403) is
  not transient (retrying cannot fix proxy credentials); a proxy's 5xx (502, 503, 504: it could not reach the server)
  is transient. A proxy that resets the connection (RST) after reading the CONNECT is a reset like any other: a GET
  is re-sent once ("Differences from Java", item 4).
- A proxy that closes the connection instead of answering the CONNECT (the request that opens the tunnel through
  the proxy) fails the call after that one CONNECT, with `LPGTransportError` code `ECONNRESET` and
  `requestMayHaveBeenProcessed: false`; Java too sends one CONNECT and fails. The undici that Node 24 bundles (7.x;
  undici is the HTTP client inside Node's `fetch`) would reconnect to such a proxy without end, thousands of times a
  second, even after the call timed out; undici 7.30.5 and 8.6.0 fixed this. The
  default transport (`fetchTransport`) applies
  the same fix: from its first call on, it listens on undici's `undici:client:connectError` diagnostics channel
  (Node's `node:diagnostics_channel` publish/subscribe hooks), and when one of its own calls fails to connect that
  way, it changes the error's code from `UND_ERR_SOCKET` to undici 8.6.0's `UND_ERR_PRX_CONN`, so undici stops
  reconnecting. Nothing else changes, but other subscribers to that channel see the new code. Its scope is the SDK's
  own connections: it acts only on connection attempts started inside a `fetchTransport` call (tracked with
  `AsyncLocalStorage`). With the default dispatcher (no limit on connections per server), your own `fetch` or undici
  requests in the same process are untouched, to the same server or any other, unless they start inside an SDK call
  (below). With a dispatcher that limits connections per server, a request of yours queued on a connection the SDK
  started fails at the first CONNECT too (undici 8.6.0's behaviour), and an SDK request that waits for a connection
  one of yours started is not covered (it behaves as on plain Node 24). Code that runs inside the SDK's `fetch` call (a diagnostics channel subscriber, a
  dispatcher interceptor) and starts a request there gets the fix too.
- **From Java's system properties**. The JVM's settings do not carry over; map them:

  | Java | Node / this SDK |
  |---|---|
  | `-Dhttps.proxyHost=h -Dhttps.proxyPort=p` | `HTTPS_PROXY=http://h:p` (STS always; LPG with `NODE_USE_ENV_PROXY=1`) |
  | `-Dhttp.proxyHost` / `-Dhttp.proxyPort` | `HTTP_PROXY=http://h:p` (only `http:` URLs: LPG and STS are https) |
  | `-Dhttp.nonProxyHosts="a.com\|*.b.com"` (covers https too) | `NO_PROXY=a.com,.b.com` (`,` instead of `\|`, `.x` instead of `*.x`) |
  | `-Djava.net.useSystemProxies=true` | none: set `HTTPS_PROXY` / `NO_PROXY` from the system settings yourself |
  | `-Djavax.net.ssl.trustStore=…` (+ `trustStorePassword`) | `NODE_EXTRA_CA_CERTS=/path/ca.pem` (PEM; adds to Node's bundled CAs, read at start) |
  | proxy `Authenticator` | credentials in the proxy URL (`http://user:pass@h:p`); untested |

  Java ignores `HTTPS_PROXY`; one JVM setting covers STS and LPG. Here STS honours `HTTPS_PROXY` always, LPG fetch only
  with `NODE_USE_ENV_PROXY=1` (or an undici dispatcher).
- **CA certificates**: `NODE_EXTRA_CA_CERTS=/path/ca.pem` (read at process start) adds a corporate or proxy CA for
  both fetch and STS. A TLS certificate failure is `LPGTransportError` (or `LPGCredentialsError`) with
  `transient: false` and the TLS code (for example `UNABLE_TO_VERIFY_LEAF_SIGNATURE`).
- Proxy support was tested end to end through a local CONNECT proxy, on a host with only a loopback network. A proxy
  that requires authentication was not tested.

## Bundling

- esbuild (ESM or CJS output, `--platform=node`) and webpack (`target: "node"`) bundles work, minified or not, from a
  directory without `node_modules`. With static credentials the AWS SDK is never loaded, nor `node:http` /
  `node:https` (only a `roleArn` client loads them).
- An esbuild **ESM** bundle that uses the `roleArn` (STS) path pulls in the AWS SDK's CommonJS http handler, which
  `require()`s Node built-ins. Keep `@aws-sdk/credential-providers` external (`--external:@aws-sdk/credential-providers`,
  installed next to the bundle), or add `--main-fields=module,main`, or a banner
  `import { createRequire } from "module"; const require = createRequire(import.meta.url);`. Without it every call
  fails with an `LPGCredentialsError` that quotes esbuild's `Dynamic require of "node:https" is not supported` and ends
  with "(a bundler put the AWS SDK's CommonJS code into an ESM bundle: keep @aws-sdk/credential-providers external)".
- Keep the SDK's `name`s: they are literal, so `--minify` is safe.

## Differences from Java

The reference is Java SDK 1.0.0 (`software.amazon.lending:amazon-lpg-api-sdk-java:1.0.0`, tag `v1.0.0`), which runs
on google-http-client 1.47.1, as its README pins. The port is wire-compatible with it, and client-side bugs are not
copied. Every known difference is listed here. Nimbus (nimbus-jose-jwt) is the JOSE (JSON Object Signing and
Encryption) library the Java SDK uses.

1. **Numbers.** Decimals are written exactly as Java's `BigDecimal.toString()` writes them, so the payload
   bytes equal Java's: plain with the scale kept (`20000.00`, `0.000001`), and the exponent form when the scale is
   negative or the adjusted exponent is below -6 (`Decimal.from("1E+3")` is sent as `1E+3`, `0.0000001` as `1E-7`,
   `0.0000000` as `0E-7`, a `1.0E+2` read from a response is written back as `1.0E+2`). Reading stays lenient, and
   `Decimal.toString()` stays the plain form (`"1000"`). Nulls are omitted and primitives are always sent, as in Java (`"version":0`, `"term":0`).
   Keys are sorted as in Java, though the order is not significant. Strings have Java's bytes: an unpaired surrogate
   is sent as `?` (Java's `getBytes(UTF_8)`; the secureHash HMAC too) and control characters are escaped in
   upper-case hex (`\u001F`), as Jackson writes them.
2. **`long` values.** `version` and `referenceTime` are `bigint`. Read from a response, they never pass through a JS
   `number`; on a write, a JS caller may also pass a safe-integer `number` or an integer string, converted exactly.
3. **HTTP errors** keep the real status, with one class per status:
   - 400 `LPGInvalidRequestError`;
   - 401 `LPGUnauthorizedError` (Java: `LPGUnknownErrorException`, 500);
   - 403 `LPGForbiddenError`;
   - 404 `LPGNotFoundError`, which extends `LPGInvalidRequestError` (Java: 400);
   - 409 `LPGConflictError` and 412 `LPGPreconditionFailedError` (Java: Unknown);
   - 429 `LPGThrottledRequestError`;
   - 500 `LPGServiceError`;
   - 502, 503 and 504 `LPGServiceUnavailableError` (Java: only 502 is transient);
   - anything else `LPGUnknownError`.

   4xx classes extend `LPGClientError` and 5xx classes `LPGServerError`, like Java's `LPGClientException` and
   `LPGServiceException` (so a Java `catch (LPGServiceException)` ports to `instanceof LPGServerError`, which
   also covers 503/504). `LPGUnknownError` (other statuses) extends neither, as Java's `LPGUnknownErrorException`.
   `transient` is true for 429, 502, 503, 504, known network failures and timeouts, and a proxy's 5xx (not for other
   TLS or proxy failures, or unknown errors). 429 counts as transient (retryable). The SDK itself never retries, apart from item 4's GET re-send ("Retrying").
4. **I/O errors** (connection refused or reset, timeout, TLS) become `LPGTransportError`, with the original error as
   `cause`, a message that names `host:port` (never the path or headers), and a `code`: `ECONNREFUSED`, `ECONNRESET`
   (also a connection closed by the server, a TLS error after the handshake, which undici reports as a closed
   socket, and a proxy that closed the CONNECT, which is never sent and not re-sent), `ENOTFOUND`, `ETIMEDOUT_CONNECT` (undici's 10 s connect timeout, a system `ETIMEDOUT` from
   `connect`, or a TLS handshake timeout `ERR_TLS_HANDSHAKE_TIMEOUT`), `ETIMEDOUT_READ` (the SDK's own timer: no response or body in time; or a system `ETIMEDOUT` outside
   `connect`, e.g. a TCP retransmission timeout on an open connection), `EPROXY` (the proxy refused the tunnel), a
   TLS code, or another system code. With `timeoutMs` under 10 s a hung connect is also reported as
   `ETIMEDOUT_READ` (fetch does not say which phase was running), and so is a proxy that never answers the CONNECT
   (after `timeoutMs`); on the STS path a TLS handshake that hangs is `ETIMEDOUT_READ` too. Both err on the safe side
   (`requestMayHaveBeenProcessed: true`). Java reports `connect timed out` or `Read timed out` (20 s each).
   **One silent re-send, GET only**: when a GET's connection is reset or closed before the response headers arrived
   (e.g. a keep-alive connection the server dropped), the default transport re-sends it
   once, as the JDK's HttpURLConnection does for a request it does not stream (Java and this SDK each
   send 2 requests). POST and PUT are **never** re-sent, in Java (google-http-client streams them) or this SDK: they fail
   with `ECONNRESET`. A timeout, or a failure after the response headers arrived, is not re-sent. A custom
   `lpg.transport` gets no re-send; nor does a refused connection (ECONNREFUSED: nothing was written, and the JDK
   re-sends only a request it wrote). Java lets the raw `IOException` through.
   Only on malformed server data: a server that closes after part of the status line or headers is read
   by Java as an empty response (`IllegalArgumentException: no JSON input found`; a reset GET is
   re-sent), while this SDK re-sends a GET once and fails a POST/PUT with `ECONNRESET`
   (`requestMayHaveBeenProcessed: true`); a body cut short is an `IOException` in Java and `ECONNRESET` here.
5. **Composite helpers** (GET, change, PUT/POST) keep JSON members the SDK does not model and send them back. This
   applies to any object the client returned. Java drops them.
   - `closeCreditApproval` ignores `closedOn` and `confirmApplication` ignores `confirmedOn`, as in Java. This is
     documented, not fixed.
   - A composite whose GET returns no `details` creates them. Java throws a NullPointerException. So does `closeLoan`;
     `createApplication(offerId, createdOn)` and `createLoan(creditApprovalId, ...)` proceed and copy no terms.
6. **STS.**
   - The AWS SDK STS client is used (`fromTemporaryCredentials`, loaded on first use): POST to the **global endpoint
     `https://sts.amazonaws.com`** (as Java; Java sends a GET), signed for us-east-1, no retries, 5 s connect and 10 s
     request timeouts (a hung STS fails after 10 s: `throwOnRequestTimeout`), a 10 s socket idle timeout (a body
     that stalls), an overall 15 s deadline per refresh, and one retry of a connection reset on an open connection
     before any response (a pooled connection dropped by a NAT or the server; Java's HttpURLConnection retries too; a
     reset during connect or the TLS handshake is not retried). Idle pooled connections
     are closed after 30 s. When the 15 s deadline fires, the SDK destroys the sockets of its own STS agents, so an
     abandoned STS request does not keep the process alive. `useFipsEndpoint` and `useDualstackEndpoint` are forced
     off, so `AWS_USE_FIPS_ENDPOINT` / `AWS_USE_DUALSTACK_ENDPOINT` (or `use_fips_endpoint` /
     `use_dualstack_endpoint` in `~/.aws/config`), which would make every refresh fail ("FIPS and custom endpoint are
     not supported"), do not apply; Java reads nothing from the environment. Set them in `aws.stsClientConfig` to opt in.
     Two AWS SDK behaviours Java does not have: the STS User-Agent in your CloudTrail is `aws-sdk-js/...` (Java:
     `Google-HTTP-Java-Client/1.47.1 (gzip)`; `AWS_SDK_UA_APP_ID` is appended), and the AWS SDK corrects STS clock skew
     from the response `Date` (after a `SignatureDoesNotMatch` with a `Date` 1 h ahead, the next refresh
     signs 60 min later and succeeds; Java keeps failing at STS). LPG requests are not corrected, so on a skewed host
     the failure moves to LPG (403 or 401). A regional endpoint is opt-in: set
     `region` (and optionally `endpoint`, which needs its `region`) or `useGlobalEndpoint` in `aws.stsClientConfig` (a member set to `undefined` counts as unset). Session names with `+` or `=` work; Java encodes
     them twice. Endpoint URLs configured in the environment or the shared config file (`AWS_ENDPOINT_URL_STS`,
     `AWS_ENDPOINT_URL`, `endpoint_url`) are ignored by default (`ignoreConfiguredEndpointUrls: true`; set it to
     `false` in `aws.stsClientConfig` to opt in), as Java reads nothing from the environment.
   - The default role session name is `lpg-sdk-js` (Java requires one). It appears in CloudTrail and in trust
     policies conditioned on `sts:RoleSessionName`: set `aws.sessionName` if yours matter. No `DurationSeconds` is
     sent (STS default, 1 hour).
   - An STS failure is `LPGCredentialsError` carrying the STS `status`, `errorCode` and `requestId`, and no LPG request
     is sent. Java maps it to an LPG HTTP error class. The message keeps the status, error code and request id;
     ARNs and 12-digit account IDs are redacted, and the `cause` is a sanitised copy of the AWS SDK error (no
     `$response`, no request headers): `err.cause` is not the original error object, and keeps only `name`, the
     redacted `message` and `stack`, `code`, `$fault` and the primitive `$metadata` fields (other properties, e.g.
     the credential chain's `tryNextLink`, are dropped; the copied `stack` keeps its line breaks). The AWS SDK's own
     text may still say "inspect the hidden field {error}.$response": that field is the one removed. STS text in messages has control characters escaped and `Credential=`,
     `Signature=` and tokens redacted too. `transient` is true for known network errors and timeouts, STS 5xx, 429 and
     throttling codes (`Throttling`, ...); false for TLS and proxy failures, other refusals and unknown errors (a
     caller provider's `ENOENT` included). A connection reset after STS response bytes arrived carries that status
     (`STS 200`) and is transient, but the SDK does not retry it (the one STS retry is only for a reset before any response).
   - `credentials` with `roleArn` assumes the role with those credentials as the base (Java has no such option);
     `credentials` together with `awsAccessKey`/`awsSecretKey` is a TypeError.
7. **Response envelope.** Responses are handled as in the Java SDK: the signature is verified and the `payload`
   claim is read. The envelope accepts JWE RSA-OAEP-256/A256GCM only, and JWS RS256 or PS256 only.
   Headers and claims are parsed as Nimbus parses them, with Java's messages: a header with `enc` is a JWE header
   (`{"alg":"RS256","enc":…}` is "Invalid JWE algorithm: RS256"), any other JWS `alg` is "Invalid JWS algorithm: …";
   a non-string `kid`, a header over 20,000 characters, a repeated top-level member (allowed only after a `null`
   value, as Gson), or a registered claim of the wrong type (`exp`/`nbf`/`iat` not a number, `iss`/`sub`/`jti` not
   a string, `aud` not a string or string list) is "Failed to parse payload". Header text in messages has control
   characters escaped (Java prints it raw).
   Malformed envelopes: Java accepts a `!` inside a segment, a 16-byte GCM IV and
   invalid UTF-8 after the inner JWS (Nimbus skips non-base64url characters and decodes with U+FFFD); this SDK refuses
   them (`Failed to decrypt payload`, `Failed to parse payload`). Both accept `=` padding and a line break inside a
   segment and a `zip: "DEF"` JWE, and both refuse a trailing 1-character group. Only malformed data differs.
   This SDK refuses RFC 7797 unencoded payloads; the Java SDK accepts them; LPG never sends
   them. A JWS with `b64: false` (with or without `crit`) is an `LPGSignatureError("Failed to verify signature")`.
8. **Logging.** Nothing is logged. Java's HTTP library logs `x-api-key` and the session token at CONFIG level.
9. **TKZ bank layer and the Java security classes.** Ported: the RS256 secureHash, the secret-key unwrap,
   `encryptBankAccountNumber` (see Usage) and the classes partners call directly (Usage, "Java helper classes"). The
   RS256 claims are semantically equal but not byte-equal to Java's: json-smart escapes `/` as `\/`, this SDK writes `/`
   (Amazon's bank account verification service verifies the bytes it receives); without a `/` the TKZ JWS is byte-identical. The JWS and JWE headers have Nimbus's
   member order (`{"kid","typ","alg"}`, `{"kid","cty","enc","alg"}`, byte-equal to Java's). The PS256 claims
   have another member order than Nimbus's (this SDK writes `payload, iat, nbf, exp, jti`; Nimbus `nbf, exp, payload, iat, jti`), and Nimbus (Gson) escapes U+2028/U+2029 in the claims as `\u2028`/`\u2029`
   where this SDK writes them raw; the server parses them, so the values are equal. `encryptBankAccountNumber`'s
   header is byte-identical to Java's.
10. `Repayment.lastUpdatedOn` is sent and read. A Java mapper bug drops it in both directions.
11. **Enums**: an enum value the SDK does not know is passed through as a string, so a new LPG status does not break
    callers; the TypeScript enum types are open unions (except `TermUnit`, used only by `CreateOfferAsyncRequest`, whose
    value you supply and the SDK checks: a closed union, and `VerificationType`, which the client sets), and the value
    lists are frozen (arrays, except `ApplicationRejectionCode`, one array per category, and `VerificationType`, a
    map; check a value with `isKnown`: Usage, "Enum values"). Java throws IllegalArgumentException. **Composite
    helpers do not write one back**: when the GET of a composite (`close*`, the lock helpers, `receive`/`approve`/`reject`/
    `abandonApplication`, the create helpers that read first) returns a value outside the SDK's known list in a
    member Java types as an enum (statuses, `bankIdCodeType`, `allowedUpdates`, `rejectionCategory`,
    `statusReasonCode` by status, `offerType`, `TermUnit` in `CreateOfferAsyncRequest`), it throws
    `LPGInvalidResponseError` ("... a value this SDK does not know, so it does not write the object back (Java refuses it on the GET)") with
    the GET's response, before any write, as Java fails on that GET. `ApplicationStatus` `AUTHORIZED` is known (item 29).
    **A value you supply is checked too**: where Java's type is an enum, so that javac lets no unknown
    value through, an unknown (or wrongly cased) value gives a `TypeError` before any request (the composites check
    their arguments before their GET). This covers the `rejectApplication` category, the `abandonApplication` code,
    the `relockAccount` `bankIdCodeType`, `createOffer`'s `offer.offerStatus`, and every enum member of a model passed
    to `create*` / `update*`, `LPGRequestHandler.makeRequest` or `toWireJson`: the statuses, `bankIdCodeType`,
    `allowedUpdates` elements, `rejectionCategory`, `offerType`, `TermUnit` in `CreateOfferAsyncRequest`, and the
    lender snapshot statuses. Not checked, as Java cannot refuse them either: the rejection code and
    `statusReasonCode` (Java's `ApplicationRejectionCode` / `ApplicationStatusCode` are interfaces with one method,
    `name()`, so a lambda or a code of another category compiles and is sent), and the term units Java types as
    `String` (offers, applications, credit approvals, loans): an unknown one there is sent, and LPG answers 400.
    **Read-then-update**: a model read with an enum value the SDK does not know (kept
    by the open read above) and passed unchanged to `update*` / `create*` or `toWireJson` is refused the same way, a
    `TypeError` and 0 requests, like every other unknown enum on a write. Java cannot even read such a record (its
    GET fails), so no Java code path sends it back.
12. Reading responses. These follow Java (google-http-client and Jackson) unless a point says otherwise:
    - A JSON string into a primitive integer (`int`, `long`) is read as `Integer.valueOf`/`Long.valueOf` does: a
      sign and decimal digits only (`"+5"`, `"007"`), no spaces, fraction or exponent. A boxed integer
      (`pastDuePeriod`, `referenceTime`) refuses strings.
    - A JSON integer token longer than 20 characters (outside the 64-bit range, as JSON has no leading zeros) is
      refused at once, before any big-integer conversion (a multi-megabyte `version` costs no CPU time).
    - A JSON number with a fraction or exponent into an integer is read as a double and truncated toward zero; out
      of range is refused.
    - A JSON string into a boolean is `Boolean.valueOf`: `"true"` in any case is true, any other string is false.
    - A `null` payload is an empty object.
    - A string in a decimal member is refused, as in Java.
    - **Differs from Java**: an explicit JSON `null` member is read as absent, so a primitive member gets its default (`0`,
      `false`). Java reads google-http-client's "null instances" instead (an empty object, `""`, `0`, the epoch,
      and `true` for a `Boolean`), and refuses `null` in a primitive member. These are not copied.
13. An application response without `details` is returned without details. Java throws a NullPointerException.
14. Timestamps are read as in Java (`DateTime.parseRfc3339`): `T` or `t` only, a zone only after a time, UTC when
    there is no zone, and out-of-range fields roll over (`2026-02-30` is `2026-03-02`, `24:00` is the next day).
    The fraction is a fraction of a second, truncated to milliseconds (`.5` is 500 ms), as in Java. Differences:
    - More than 9 fraction digits: Java refuses them (NumberFormatException), this SDK reads them (reading stays lenient).
    - Dates before 1583 use the proleptic Gregorian calendar (Java uses the Julian one; on
      writing too, so Java sends a shifted instant for such a date and this SDK the right one). Java uses the Julian calendar before
      1582-10-15: `1582-10-10` (in Java's 10-day gap) reads as `1582-10-20`, year `0000` as 1 BC, and an earlier
      date keeps its text but is a different instant (`1000-01-01` is 5 days later in Java).
15. A JWE whose content is not a JWS (or whose JWS header does not parse: `alg` `none` or not a string, an `enc`, a
    non-string `kid`, a repeated member), and a JWE header without `alg` or `enc`, give
    `LPGEncryptionError("Failed to parse payload")`. Java throws a NullPointerException (an
    IllegalArgumentException for a JWE `alg` of `none`). So does a verification-key response without
    `encryptedSecretKey` (`getVerificationKey`; Java: "payload is marked non-null but is null"). A missing `kid` on a
    response falls back to the active key, as in Java.
16. `getRedirectUrl` returns a WHATWG `URL`, which is normalised (`https://a.b` becomes `https://a.b/`). Only the
    protocols `java.net.URL` accepts are allowed, so `file:` and `jar:` URLs are returned too, as in Java: check the
    scheme before sending a browser there. A malformed URL is `LPGUnknownError` with the SDK's own message, not the
    JVM's.
17. **Redirects.** Only redirects within the same origin (scheme, host and port) are followed, over https (http
    only on a loopback host, for local gateways); a redirect to another origin (another scheme included: `http:`,
    `data:`, ...) or to a URL with user info is returned as the 3xx (`LPGUnknownError`), and nothing is sent there. Java
    follows a redirect to any host and scheme, with the API key and the session token. LPG does not redirect, and a
    followed hop to another origin would return that server's answer as LPG's. Otherwise these follow Java
    (google-http-client 1.47.1):
    - 301, 302, 303, 307 and **308** with a Location are followed, up to 10 times, without `Authorization`; 301, 302,
      307 and 308 keep the method and body;
    - a Location that is empty or names the same URL is followed too, so one call can send a POST up to 11 times to
      the same URL (the first send and 10 hops);
    - a 303 becomes a GET without a body.
18. **Timeouts.** One 20 s deadline per HTTP call, redirect hops included. Java has 20 s connect plus 20 s read per
    hop.
19. **Headers.**
    - The version header is `x-amz-lpg-sdk-ver: <package version>-js` (`1.2.3-js` for version 1.2.3), a form LPG
      records as an SDK version (it records anything outside `\d{8}` or `\d+.\d+.\d+(-suffix)` as `other`). It is sent
      but not signed.
    - The User-Agent is `amazon-lpg-api-sdk-js/<version> node/<process.version>`, not signed. Java sends
      `Google-HTTP-Java-Client/1.47.1 (gzip)`.
    - fetch's own headers differ from the JDK's: `accept: */*` (Java `text/html, image/gif, image/jpeg,
      */*; q=0.2`), `accept-encoding: br, gzip, deflate` over https on Node 24 (`br, gzip, deflate, zstd` on Node 26; Java `gzip`; fetch decodes every encoding it asks for), and
      `accept-language: *` and `sec-fetch-mode: cors` (Java has none); names are lower case. TLS: fetch offers ALPN
      `http/1.1`, the JDK offers no ALPN. None of these is signed; LPG's test endpoints accept them.
20. **Arguments.**
    - A null or undefined argument that Java marks `@NonNull` gives a `TypeError` ("x is marked non-null but is
      null") before anything is sent.
    - `updateApplication(null)` and `updateAccountLock(null)` give `LPGInvalidRequestError("Invalid resource ID")`, as
      an object without its ID does (Java reads the ID first and throws a plain NullPointerException); the other
      `update*` methods, whose Java parameter is `@NonNull`, give the `TypeError` above.
    - A `Date` argument is checked before any request (a composite's GET included): a valid `Date` ("<name> must be a
      valid Date") in the years 0001-9999 UTC ("<name> must be a Date in the years 0001 to 9999"), else a `TypeError`.
      `confirmApplication`'s `confirmedOn` and `closeCreditApproval`'s `closedOn`, which are not sent, take a valid `Date`
      in any year, as in Java.
    - Extra arguments (`getOffer("o", "x")`, `closeLoan(id, date, undefined)`) are a `TypeError` at the call, and
      unknown options, at the top level (`config.<name> is not an option (security, aws, lpg)`) or in `security`,
      `aws` and `lpg` (`lpg.timeoutMS`, `aws.rolearn`,
      `security.defaultAmazonEncryptionKeyID`) a `TypeError` at `initialize`, as javac would refuse them (a misspelt
      option would otherwise be ignored: a wrong kid or no role, then a 401/403); trailing optional arguments may
      still be left out.
    - An `int` argument (`requestedTerm`, `approvedTerm`, `term`) must be an integer from -2^31 to 2^31-1 (Java's
      `int`), checked before the helper's GET.
    - A model argument is checked as javac checks its type, before anything is sent: a `Decimal`, `Date`, array or
      other built-in, a model the SDK decoded as another type (it remembers the type), or an object with a member
      (set to a value) that the model does not have is a `TypeError`. Plain objects and class instances with the
      model's members are accepted.
    - A wrong-typed argument that a composite helper uses only in its write (an ISO string where a `Date` is
      expected) is a `TypeError` after the helper's GET; tsc refuses such calls.
21. **Overloads.** Java picks an overload at compile time; this SDK decides at run time, as javac would, by argument
    count and then by the types of the non-null arguments. Where javac would not compile the call, this SDK throws a
    TypeError and sends nothing: no overload of that argument count, an argument type no overload accepts, or a `null`
    / `undefined` where the same-count overloads differ (javac: ambiguous). `undefined` counts as `null`, and a
    trailing `undefined` counts as an argument (7 arguments, the last `undefined`, select the repayment-rate
    `receiveApplication`, which then refuses the missing `requestedInterest`). Two such places:
    - `approveApplication`'s two 9-argument overloads differ only in the 7th argument (`approvedInterest`, a
      `BigDecimal`, in the repayment-rate variant; `accountLockRequired`, a `Boolean`, in the APR +
      `automatedRepaymentsEnabled` variant): it must be a decimal or a boolean, and the types say so (that position
      is `boolean`, not `boolean | undefined`, so tsc refuses `undefined` and `null` there too). javac accepts a typed
      `(Boolean) null` there, which has no TypeScript form: with the APR + automated variant, `accountLockRequired` cannot be
      left unset (send the change with `updateApplication` instead).
    - `verifyBankAccount` / `verifyWithLockAndConfirm` with 3 arguments: the first must be a `VerificationKey` object
      or an application ID string. (A Java caller passing a typed `null` gets that overload's NullPointerException.)
22. **Configuration.**
    - `initialize` takes one options object `{security, aws, lpg}` instead of three interfaces. `apiVersion`
      defaults to `V1_1`.
    - The SecurityConfig members that Java's client never reads are not offered (`defaultAmazonSigningKeyId`,
      `amazonStandbyEncryptionPublicKeyProvider`, `defaultAmazonStandbySigningKeyId`,
      `defaultAmazonStandbyEncryptionKeyId`, `defaultStandbyEncryptionKeyId`): drop them from a ported Java config.
      Each is a TypeError with its own message (`security.<name> is not used: the Java SDK's client does not read it
      either; remove it`). Do not rename `defaultAmazonSigningKeyId` to `defaultSigningKeyId`: that is your
      signing key's ID.
    - The four required key providers must be set (`security.<name> is required`, a TypeError); Java fails later
      with a NullPointerException, or (no Amazon signing key) sends the request and fails on its response.
    - `aws.roleArn`, when set (not `null`/`undefined`), must be a non-empty string.
    - A missing key that `initialize` loads (Amazon's encryption key, your signing and encryption keys, the verification
      key) fails there with `LPGKeyError`; Amazon's signing keys and the standby keys are looked up by `kid` when a response
      arrives (as in Java), so a missing one fails that response.
    - A custom `lpg.transport` that resolves something other than a response gives
      `LPGTransportError("Transport returned no response")`; one whose `status` is not an integer from 100 to 999
      gives `LPGInvalidResponseError`, without response info.
    - `new StringSecurityKeyProvider(pem, null)` / `new FileSecurityKeyProvider(path, null)` answer for any key ID,
      as Java's `(pem, null)`.
23. **Verification secret.** Base64 is read as Java's `Base64.getDecoder()` does: the strict alphabet, padding
    optional but correct when present (so `YWI` is accepted, as in Java; PEM key bodies too). An invalid secret, or an
    empty one, gives `LPGInvalidRequestError` (Java: IllegalArgumentException); a key that went through
    `JSON.stringify` (`secretKey: "[REDACTED]"`) gets a message that says so: pass the key object itself.
24. **Keys under 2048 bits** are refused in every role: signing (PS256, and the TKZ RS256 hash) and verifying give
    `LPGSignatureError`, encrypting and decrypting `LPGEncryptionError`. Java refuses them only for PS256 signing and
    RSA-OAEP decryption (IllegalArgumentException); it accepts them for encryption (to Amazon's encryption or
    verification key), TKZ RS256 signing and verification. The keys of LPG and of Amazon's bank account verification
    service are 2048 bits or more. So Java's `encryptBankAccountNumber` encrypts with a 1024- or 2047-bit key, and
    this SDK refuses it (`LPGEncryptionError("Unable to perform encryption")`).
25. **Unreadable response members.** A 200 response member of the wrong JSON type, or a string Java's rules refuse
    (item 12), gives `LPGInvalidResponseError` ("Invalid response: unexpected value for <path>"). Java throws the
    JSON library's IllegalArgumentException (`key <name>`) or NumberFormatException. Likewise a 2xx payload that is
    not JSON (empty, a BOM, truncated) gives `LPGInvalidResponseError("Invalid response: the payload is not JSON")`;
    Java throws Jackson's JsonParseException / JsonEOFException or IllegalArgumentException("no JSON input found").
26. **Requests refused locally** (TypeError, nothing sent), where Java fails too or sends something invalid. The refusal comes
    before any network call, so on the `roleArn` path no STS request is made either; Java calls STS first, so when STS
    fails Java reports the STS error where this SDK reports the TypeError:
    - a `null` list element (`allowedUpdates: ["UNLOCK", null]`: Java throws a NullPointerException; for a
      `repayments` list Java drops the null element silently);
    - a `Date` to be sent outside the years 0001-9999 UTC (it has no RFC 3339 form), also one
      read from a response and written back by a composite helper (`0001-01-01T00:00:00+14:00` reads as 0000-12-31
      UTC: `closeLoan` then refuses with `Loan.details.createdOn must be a Date in the years 0001 to 9999`; Java
      sends it, with the year of era);
    - an `LPGRequestHandler.makeRequest` URL with user info, or with a dot segment or other text that fetch would send
      as another path (Usage, "Java helper classes"; Java sends the path as written);
    - `-0` / `-0.00` are sent as `0` / `0.00` (BigDecimal has no negative zero).
27. **Error bodies** are decoded with the charset the response declares, UTF-8 when none. API Gateway sends
    `application/json` with no charset, which Java decodes as UTF-8 too. Bodies over 16 MiB (after content decoding)
    are refused with `LPGInvalidResponseError`
    (with the status and headers). The cap applies to the envelope, about 1.8 times the JSON payload, so the largest
    response payload is about 9 MB (LPG's own limit is 6 MB).
28. **Response members named `__proto__` or `constructor`** are kept as own data (unknown fields and maps) and sent
    back; Java behaviour on them was not checked.
29. **`isActiveCreditApprovalPresent`** (a top-level application member in LPG's API) is modelled on
    `Application`. Java does not model it (it would drop it). `ApplicationStatus` also lists `AUTHORIZED` (in LPG's
    model; Java throws on it).
30. **Local refusals** (invalid resource ID, test route on production) have `status` undefined; Java reports 400.
31. `createApplication` / `updateApplication` with an application without `details` send it without details; Java
    throws a NullPointerException. No verification key provider gives `LPGKeyError` (before anything is sent); Java
    throws a NullPointerException. A TKZ secret with an unknown `kid` gives `LPGSignatureError`; Java a
    NullPointerException.
32. `Decimal.equals` compares values (`1.0` equals `1.00`); Lombok's `BigDecimal.equals` is scale-sensitive.
33. **HTTP error messages.** Java (google-http-client 1.47.1) adds a line with the method and URL (`GET <url>`) after
    the status line; this SDK leaves the request URL out on purpose, so a message never holds the path (resource IDs) or
    query. The rest is Java's `"<status> <reason>\n<body>"`. With no reason phrase from the server, this SDK uses the standard
    one for the statuses in its table (`400`, `403`, `429`, ...: `403 Forbidden`, where Java prints `403`); for others
    (`501`) the message is the bare status, as Java.
34. A user subclass of an SDK error reports its SDK parent's `name` (names are literal so that minifiers keep them).
35. Key errors name the problem and the configuration slot (`... (signing key)`): a private key PEM where a public one
    is expected, PKCS#1 `RSA PRIVATE KEY` (with the `openssl pkcs8 -topk8 -nocrypt` hint). PEM bodies are read with
    Java's whitespace (`[ \t\n\x0B\f\r]`): an NBSP or a BOM inside is refused, as in Java. A missing key file is the
    file system error (`ENOENT`), as Java's IOException.
36. Model types declare `Decimal` and `string` (term units) for request members; the run time also accepts decimal
    strings and bigints there, as for method arguments (`DecimalInput`).
37. `Decimal.from` trims surrounding JSON whitespace (space, tab, LF, CR: `" 1 "`; `new BigDecimal(" 1 ")` throws) and refuses some forms
    BigDecimal accepts: a leading `+`, a bare `.5` or `5.`, and leading zeros (`01`, also before an exponent:
    `000e-2`, which `new BigDecimal` reads as `0E-2`). None of these is a JSON number, so a response never holds one.
    Other whitespace (an NBSP) is refused, as Java refuses it. Values Java's `BigDecimal` cannot hold (an exponent, scale
    or adjusted exponent outside the `int` range: `1E+2147483648`) are refused. A `Decimal` is not a JS number: `<`,
    `+`, `==` and `Number(d)` throw a TypeError (use `compareTo` / `equals`); `String(d)` and template literals give
    `toString()`, the plain text, or Java's `toString()` for a scale beyond +-1000.

## Limitations

- No `AbortSignal` per call, no clock-offset option and no debug hook. There is no separate low-level API: the
  envelope, request handler and codec are exported only as the Java SDK's public classes (Usage, "Java helper classes"), plus helpers
  of this SDK's own, for example `fetchTransport`, `isKnown`, `errorForStatus`, `Messages`, `defaultKeyId`,
  `unknownFields`, `JsonNumber`, `jsonReplacer` and `formatTimestamp`.
- Key providers must return an in-process `KeyObject` (no HSM signing).
- **`diagnostics_channel` subscribers see credentials.** Node's fetch (undici) publishes every request on
  `diagnostics_channel` (`undici:request:create`, `undici:client:sendHeaders`, ...) with its headers, so any code in
  the process that subscribes sees `x-api-key`, `authorization` and `x-amz-security-token`. The SDK cannot turn
  this off; do not run untrusted code (or diagnostics agents you do not trust) in the same process.

## Development

Requires Node.js 24.5 or later; running the tests needs macOS or Linux (they use Unix sockets and symlinks).

```
npm ci
npm run build        # scripts/build.mjs: dist/esm and dist/cjs with type declarations (also run by prepack)
npm test             # checks the format (Prettier) and lints (ESLint), builds, type-checks src and test, checks the
                     # public API against etc/lpg-api-sdk.api.md (API Extractor, no warnings allowed), then runs the
                     # tests with coverage (100% lines and functions)
npm run lint         # ESLint alone (eslint.config.mjs)
npm run format       # rewrites the code files in Prettier's style (prettier.config.mjs)
npm run format:check # checks them without rewriting
npm run api          # builds, then runs the same API check alone
npm run api:update   # builds, then rewrites etc/lpg-api-sdk.api.md (for an intended API change)
```

`npm test` runs with a loopback-only network guard (`test/setup/`) in every test worker: fetch, http(s), net/tls
sockets and DNS lookups for any host other than 127.0.0.1 or ::1 are refused (`localhost` is refused too: only the
literal addresses 127.0.0.1 and ::1 pass), fail the running
test, and are counted; the run ends with `NET-GUARD blocked=<n>` and fails when n > 0. Child processes do not inherit
the guard: a test whose child process could reach the network loads it there explicitly. No test reaches LPG or STS;
the test servers listen on 127.0.0.1 only.

CI (`.github/workflows/ci.yml`) runs `npm ci && npm test` on Node.js 24.5.0, the newest 24.x and the newest 26.x,
and once more against the newest dependency versions the ranges allow (`npm install --no-package-lock`), on every
pull request, on `main` and weekly, so a new minor of jose, @smithy/signature-v4 or the AWS SDK shows up there before
it breaks users. To run that last one locally: `npm install --no-package-lock && npm test`, then `npm ci` to go back
to the locked versions.

`package.json` keeps `"private": true`, so `npm publish` from a checkout fails; the publish workflow
(`.github/workflows/publish.yml`) removes it only in the copy it packs and publishes.

The tests, `scripts/` and these commands are in the source repository, not in the npm package.

## Security and contributing

Report a security issue as [SECURITY.md](SECURITY.md) says, not in a public issue; it also lists what the SDK cannot
protect against (never log `err.body`; code in the same process can see the request headers). See
[CONTRIBUTING.md](CONTRIBUTING.md) for bug reports and pull requests, and [CHANGES.md](CHANGES.md) for the changes in
each release.

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
