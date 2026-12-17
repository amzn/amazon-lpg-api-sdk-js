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
 * AWS credentials for signing Lending Partner Gateway (LPG) requests: the caller's own credentials or provider, or a
 * role assumed with the AWS SDK's STS client (`fromTemporaryCredentials`, loaded on first use) from long-term keys or
 * from the caller's credentials. STS: the global endpoint `https://sts.amazonaws.com` as in Java, 5 s connect / 10 s
 * request and socket timeouts, an overall 15 s deadline per refresh (body included; then the sockets of the default
 * agents this SDK created are destroyed), one retry of a connection reset before any response, as the JDK re-sends
 * Java's STS GET (see `stsProvider`; AssumeRole is safe to repeat), and `HTTPS_PROXY` / `NO_PROXY`. Credentials are
 * cached and refreshed when 60 s or less of validity remain (Java DefaultRoleManager); credentials that arrive with
 * 60 s or less left are refused. Concurrent callers share one refresh. Nothing is fetched until the first request;
 * `node:http` / `node:https` load when a role provider is built, never for static credentials.
 */
import { LPGCredentialsError } from "../errors/errors.js";
import { redactCredentials } from "../errors/redact.js";
import { printable } from "../util/printable.js";
import { classify } from "../http/net-errors.js";
import type { AwsCredentials } from "./signer.js";

/** A function returning credentials (the AWS SDK's `AwsCredentialIdentityProvider` shape). */
export type CredentialsProvider = () => Promise<AwsCredentials>;

/** The `aws` part of the client configuration (Java `AWSConfig`, plus `credentials` and `stsClientConfig`). */
export interface AwsConfig {
  /** The LPG API key (`x-api-key`). Visible ASCII only (the client checks it). */
  apiKey: string;
  /**
   * Caller-supplied credentials or provider (for example `fromNodeProviderChain()`). Without `roleArn` they sign LPG
   * requests directly; with `roleArn` they are the base credentials that assume it (for example a Lambda execution
   * role). Not together with `awsAccessKey`/`awsSecretKey`.
   */
  credentials?: AwsCredentials | CredentialsProvider | undefined;
  /** Long-term access key ID; signs the STS AssumeRole call only (needs `roleArn`). */
  awsAccessKey?: string | undefined;
  /** Long-term secret access key. */
  awsSecretKey?: string | undefined;
  /** The IAM role to assume for LPG calls, with `awsAccessKey`/`awsSecretKey` or `credentials` as the base. */
  roleArn?: string | undefined;
  /**
   * The STS role session name, with `roleArn` (default `lpg-sdk-js` when unset, a TS-only default: Java requires
   * one). It shows in CloudTrail and trust policies. Not checked here, as in Java: an empty or otherwise invalid name
   * is sent, and STS refuses it at the first refresh (an `LPGCredentialsError` with STS status 400).
   */
  sessionName?: string | undefined;
  /**
   * Extra STS client configuration (advanced), merged over the SDK defaults: region `us-east-1`, endpoint
   * `https://sts.amazonaws.com` (global, as in Java), `maxAttempts: 1`, `ignoreConfiguredEndpointUrls: true` (an
   * endpoint URL from the environment or the shared config file is not used) and the default request handler options.
   * - The endpoint is forced to the global `https://sts.amazonaws.com` unless you set any of `region`, `endpoint` or
   *   `useGlobalEndpoint` (any value, including `region: "us-east-1"` or `useGlobalEndpoint: false`), or set
   *   `useFipsEndpoint` / `useDualstackEndpoint` to `true`. Then the AWS SDK resolves it. An `endpoint` needs its
   *   `region` too, because SigV4 signs for that region.
   * - `requestHandler` as an options object is merged over the default handler options: `connectionTimeout: 5000`,
   *   `requestTimeout: 10000`, `socketTimeout: 10000`, `throwOnRequestTimeout: true` and an `httpsAgent` that honours
   *   `HTTPS_PROXY` and `NO_PROXY` and drops idle pooled connections after 30 s
   *   (`new https.Agent({proxyEnv: process.env, keepAlive: true, timeout: 30000})`; an `httpAgent` alike, without the
   *   proxy, for an `http:` endpoint). An agent you pass replaces the default one (and its proxy handling); a handler
   *   instance replaces them all. When a refresh misses its 15 s deadline, the sockets of the default agents are
   *   destroyed (not those of an agent you pass).
   * - On a Node before 24.5.0 (no `https.Agent` `proxyEnv`), with `HTTPS_PROXY` or `https_proxy` set and the default
   *   agent, `credentialsFor` throws a `TypeError` rather than send STS directly (even when `NO_PROXY` covers
   *   STS): upgrade Node, or pass `requestHandler.httpsAgent` (a proxy agent, or `new https.Agent()` to go direct) or
   *   a request handler.
   * - With the default agent, `credentialsFor` also throws a `TypeError` (naming the variable, not its value) when
   *   the `https_proxy` or `HTTPS_PROXY` that Node reads is one Node would ignore and so connect directly (no
   *   `http://` or `https://`, an upper-case scheme, `socks5://`) or cannot parse (not a URL, a line break), even
   *   when `NO_PROXY` covers STS or the endpoint is `http:`. An `httpsAgent` you pass (an agent or agent options) or
   *   a request handler skips this check and the `HTTPS_PROXY` handling.
   * Members set to `undefined` are ignored, here and in `requestHandler`. Untyped on purpose: the AWS SDK's config
   * types would tie a caller's own AWS SDK copy to this package's.
   */
  stsClientConfig?: Record<string, unknown> | undefined;
}

const REFRESH_WINDOW_MS = 60_000;
const DEFAULT_SESSION_NAME = "lpg-sdk-js";
const STS_GLOBAL_ENDPOINT = "https://sts.amazonaws.com";
/**
 * Overall bound of one credentials refresh through STS (connect, response and body; the retry included). TS-only:
 * Java bounds each step instead (5 s connect, 10 s read: DefaultRoleManager); 15 s is one of each.
 * @internal
 */
export const STS_DEADLINE_MS = 15_000;

/** `node:http` and `node:https`, loaded on the STS path only (`node:http` loads undici, http2 and zlib). */
const http = () => process.getBuiltinModule("node:http");
const https = () => process.getBuiltinModule("node:https");

/**
 * The default STS request handler options (NodeHttpHandler), with an agent that honours HTTPS_PROXY / NO_PROXY. A
 * default agent is built only for a slot (`httpsAgent`, `httpAgent`) that `caller` leaves unset: building one reads,
 * and may throw on, the proxy variables.
 */
function defaultStsHandlerOptions(caller: Record<string, unknown>): Record<string, unknown> {
  return {
    connectionTimeout: 5000,
    requestTimeout: 10000,
    socketTimeout: 10000,
    throwOnRequestTimeout: true,
    ...(caller.httpsAgent === undefined && {
      httpsAgent: new (https().Agent)({ proxyEnv: process.env, keepAlive: true, timeout: 30_000 }),
    }),
    ...(caller.httpAgent === undefined && { httpAgent: new (http().Agent)({ keepAlive: true, timeout: 30_000 }) }),
  };
}

/** `https.Agent({proxyEnv})` exists from Node 24.5.0; older versions ignore it silently. @internal */
export function proxyEnvSupported(version: string = process.versions.node): boolean {
  const [major, minor] = version.split(".").map(Number);
  return major > 24 || (major === 24 && minor >= 5);
}

/** How to bring a proxy, or go direct, without the default agent. */
const AGENT_HINT =
  "pass aws.stsClientConfig.requestHandler.httpsAgent (a proxy agent, or `new https.Agent()` to go direct) or a request handler";

/**
 * Why the default agent would not send STS through the proxy set in the environment, or undefined. Node's rule
 * (https.Agent `proxyEnv`): it reads `https_proxy`, then `HTTPS_PROXY`; it ignores a value that does not start with
 * a lower-case `http://` or `https://` and connects directly, and throws on a value that is not a URL (on Node 24 with
 * the value, password included, in its message). A line break is refused too. The value is never quoted here.
 */
function proxyProblem(env: NodeJS.ProcessEnv): string | undefined {
  const name = env.https_proxy ? "https_proxy" : "HTTPS_PROXY";
  const value = env[name];
  if (!value) return undefined;
  const scheme = /^([a-z][a-z\d+.-]*):\/\//i.exec(value)?.[1];
  const lower = scheme?.toLowerCase();
  let problem: string | undefined;
  if (scheme === undefined) problem = "does not start with http:// or https://";
  else if (lower !== "http" && lower !== "https")
    problem = "has another scheme (such as socks5://), and Node supports only http:// and https:// proxies";
  else if (scheme !== lower) problem = "has an upper-case scheme (Node reads only a lower-case http:// or https://)";
  else if (/[\r\n]/.test(value) || !URL.canParse(value)) problem = "is not a valid URL";
  return problem && `aws: ${name} ${problem}: STS would not use it as a proxy. Fix it, or ${AGENT_HINT}.`;
}

function isHandlerInstance(h: unknown): h is { handle(...args: unknown[]): unknown } {
  return typeof h === "object" && h !== null && typeof (h as { handle?: unknown }).handle === "function";
}

/** `o` without its members set to undefined (an own copy). */
function defined(o: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

/** The STS client configuration: defaults, the caller's `stsClientConfig` over them, handlers merged. @internal */
export function stsClientConfig(user: Record<string, unknown> | undefined): Record<string, unknown> {
  // A member set to undefined is unset: it neither opts into a regional endpoint nor overrides a default.
  const u = defined(user ?? {});
  const callerResolvesEndpoint =
    "region" in u ||
    "endpoint" in u ||
    "useGlobalEndpoint" in u ||
    u.useFipsEndpoint === true ||
    u.useDualstackEndpoint === true;
  const rh = u.requestHandler;
  const userHandlerOptions = typeof rh === "object" && rh !== null ? defined(rh) : {};
  return {
    region: "us-east-1",
    ...(callerResolvesEndpoint ? {} : { endpoint: STS_GLOBAL_ENDPOINT }),
    maxAttempts: 1,
    // Java reads nothing from the environment; AWS_USE_FIPS_ENDPOINT / AWS_USE_DUALSTACK_ENDPOINT (or the shared
    // config file) would otherwise make the forced global endpoint fail every refresh. Opt in here instead.
    useFipsEndpoint: false,
    useDualstackEndpoint: false,
    // Nor AWS_ENDPOINT_URL_STS, AWS_ENDPOINT_URL or `endpoint_url` in the shared config file, which would otherwise
    // choose where AssumeRole goes once the caller sets `region` or `useGlobalEndpoint` or turns on FIPS or dual-stack.
    // Opt in here instead.
    ignoreConfiguredEndpointUrls: true,
    ...u,
    requestHandler: isHandlerInstance(rh)
      ? rh
      : { ...defaultStsHandlerOptions(userHandlerOptions), ...userHandlerOptions },
  };
}

function stsProvider(c: AwsConfig, base: AwsCredentials | CredentialsProvider): CredentialsProvider {
  const env = process.env;
  const rh = c.stsClientConfig?.requestHandler;
  // Only when the default https agent would carry the proxy; NO_PROXY is not read (pass an agent to go direct).
  const defaultAgent =
    !isHandlerInstance(rh) &&
    (typeof rh !== "object" || rh === null || (rh as { httpsAgent?: unknown }).httpsAgent === undefined);
  if (defaultAgent && (env.HTTPS_PROXY || env.https_proxy) && !proxyEnvSupported()) {
    throw new TypeError(
      `aws: HTTPS_PROXY (or https_proxy) is set, but Node ${process.versions.node} cannot send STS through a proxy (https.Agent proxyEnv needs Node >= 24.5.0). Upgrade Node, or ${AGENT_HINT}.`,
    );
  }
  // Fail closed rather than let a mistyped proxy send STS directly.
  const problem = defaultAgent ? proxyProblem(env) : undefined;
  if (problem !== undefined) throw new TypeError(problem);
  let p: Promise<CredentialsProvider> | undefined;
  const clientConfig = stsClientConfig(c.stsClientConfig);
  // The default agents this SDK created (not ones the caller passed): their sockets are destroyed when a refresh
  // misses its deadline, so the abandoned request does not keep a socket (and the process) alive.
  const handlerOptions = clientConfig.requestHandler as Record<string, unknown>;
  const callerOptions = (rh ?? {}) as Record<string, unknown>;
  const sdkAgents = (["httpsAgent", "httpAgent"] as const).flatMap((k) =>
    handlerOptions[k] instanceof http().Agent && handlerOptions[k] !== callerOptions[k] ? [handlerOptions[k]] : [],
  );
  const params = { RoleArn: c.roleArn!, RoleSessionName: c.sessionName ?? DEFAULT_SESSION_NAME }; // read once
  // Loaded on the STS path only: static credentials never load the AWS SDK (and its CJS http handler).
  const assume = async () =>
    (
      await (p ??= import("@aws-sdk/credential-providers").then(({ fromTemporaryCredentials }) =>
        fromTemporaryCredentials({
          masterCredentials: base,
          params,
          clientConfig,
        }),
      ))
    )();
  return () => {
    let late = false;
    return withDeadline(
      assume().catch((e: unknown) => {
        // Retried once when an open connection is reset before any response, as the JDK's HttpURLConnection re-sends
        // Java's STS GET once; a reset during connect or the TLS handshake (nothing sent) is not retried, as in Java.
        const f = classify(e);
        if (!late && stsStatus(e) === undefined && f.code === "ECONNRESET" && f.sent) return assume();
        throw e;
      }),
      STS_DEADLINE_MS,
      () => {
        late = true;
        for (const a of sdkAgents) a.destroy();
      },
    );
  };
}

function withDeadline<T>(work: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new Error(`STS did not complete within ${ms} ms`), { name: "TimeoutError" }));
      onTimeout();
    }, ms);
    timer.unref();
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

/** Builds the cached provider the client signs with. */
export function credentialsFor(c: AwsConfig): CredentialsProvider {
  const given = c.credentials;
  if (c.roleArn != null && (typeof c.roleArn !== "string" || c.roleArn === ""))
    throw new TypeError("aws.roleArn must be a non-empty string");
  // An empty name is sent as it is: the Java SDK 1.0.0 sends an empty RoleSessionName too
  // (DefaultRoleManager.generateRequestUrl), and STS refuses it.
  if (c.sessionName != null && typeof c.sessionName !== "string")
    throw new TypeError("aws.sessionName must be a string");
  if (given !== undefined && (typeof given !== "object" || given === null) && typeof given !== "function") {
    throw new TypeError("aws.credentials must be credentials or a function returning them");
  }
  if (given !== undefined && (c.awsAccessKey !== undefined || c.awsSecretKey !== undefined)) {
    throw new TypeError("aws: set either credentials or awsAccessKey and awsSecretKey, not both");
  }
  if (given === undefined && (!c.awsAccessKey || !c.awsSecretKey || !c.roleArn)) {
    throw new TypeError("aws: set credentials, or awsAccessKey, awsSecretKey and roleArn");
  }
  const source: CredentialsProvider = c.roleArn
    ? stsProvider(c, given ?? { accessKeyId: c.awsAccessKey!, secretAccessKey: c.awsSecretKey! })
    : typeof given === "function"
      ? given
      : async () => given as AwsCredentials;
  return cached(source);
}

/**
 * Caches credentials until 60 s or less remain; one refresh at a time, and a failed refresh fails every caller waiting
 * on it (still-valid credentials are not used as a fallback, as Java). Failures become {@link LPGCredentialsError}.
 * Unlike Java, which uses whatever STS returns, a result is refused (not transient, nothing cached) when a key is
 * empty, the session token is neither a string nor absent, or the expiration is 60 s or less away (such credentials
 * would be refreshed again on every call).
 * @internal
 */
export function cached(source: CredentialsProvider): CredentialsProvider {
  let current: AwsCredentials | undefined;
  let inflight: Promise<AwsCredentials> | undefined;
  const fresh = (c: AwsCredentials) => c.expiration == null || c.expiration.getTime() - Date.now() > REFRESH_WINDOW_MS;
  const refresh = async (): Promise<AwsCredentials> => {
    try {
      const c = await source();
      if (!c || typeof c.accessKeyId !== "string" || typeof c.secretAccessKey !== "string") {
        throw new LPGCredentialsError("Credentials provider returned no credentials");
      }
      if (c.expiration != null && !(c.expiration instanceof Date && Number.isFinite(c.expiration.getTime()))) {
        throw new LPGCredentialsError("Credentials provider returned an expiration that is not a valid Date");
      }
      if (c.accessKeyId === "" || c.secretAccessKey === "") {
        throw new LPGCredentialsError("Credentials provider returned an empty access key ID or secret access key");
      }
      // undefined or null is no token, as the request handler reads it.
      if (c.sessionToken != null && typeof c.sessionToken !== "string") {
        throw new LPGCredentialsError("Credentials provider returned a session token that is not a string");
      }
      // Cached, they would be refreshed again on every call (an STS AssumeRole each time, with a fast local clock).
      if (!fresh(c)) {
        throw new LPGCredentialsError(
          `Credentials provider returned credentials that expire in ${REFRESH_WINDOW_MS / 1000} s or less (or have expired)`,
        );
      }
      return (current = c);
    } catch (e) {
      throw toCredentialsError(e);
    }
  };
  return () => {
    if (current && fresh(current)) return Promise.resolve(current);
    // Cleared once settled; refresh is async, so a provider that throws synchronously settles it too.
    if (!inflight) {
      inflight = refresh().finally(() => {
        inflight = undefined;
      });
    }
    return inflight;
  };
}

/** Redacts ARNs and 12-digit account IDs (STS messages quote the caller's and the role's). @internal */
export function redactAwsIds(text: string): string {
  return text.replace(/arn:aws[a-z-]*:[^\s"'<>,;]*/g, "arn:[REDACTED]").replace(/(?<!\d)\d{12}(?!\d)/g, "[ACCOUNT]");
}

/** The generic throttling codes of `@smithy/service-error-classification` 4.x (`THROTTLING_ERROR_CODES`). */
const THROTTLING: ReadonlySet<string> = new Set([
  "Throttling",
  "ThrottlingException",
  "ThrottledException",
  "RequestLimitExceeded",
  "TooManyRequestsException",
  "RequestThrottled",
  "RequestThrottledException",
  "SlowDown",
  "PriorRequestNotComplete",
]);

interface StsErrorShape {
  name?: unknown;
  message?: unknown;
  code?: unknown;
  Code?: unknown;
  $fault?: unknown;
  $metadata?: { httpStatusCode?: unknown; requestId?: unknown; extendedRequestId?: unknown; attempts?: unknown };
}

/** The STS HTTP status on an AWS SDK error (`$metadata.httpStatusCode`), when there was a response. */
function stsStatus(e: unknown): number | undefined {
  const s = ((e ?? {}) as StsErrorShape).$metadata?.httpStatusCode;
  return typeof s === "number" ? s : undefined;
}

/**
 * Whether an STS failure may succeed on retry: known network errors and timeouts, 5xx, 429, throttling; nothing else.
 * @internal
 */
export function stsTransient(e: unknown): boolean {
  const err = (e ?? {}) as StsErrorShape;
  const status = stsStatus(e);
  const code = typeof err.Code === "string" ? err.Code : typeof err.name === "string" ? err.name : undefined;
  if (code !== undefined && THROTTLING.has(code)) return true;
  const f = classify(e);
  // A timeout wins over any status, and a network failure over a 2xx: a body that stalls or is cut after a 200 is a
  // deserialization error with status 200.
  if (status !== undefined && !f.timeout && !(status < 300 && f.transient)) return status >= 500 || status === 429;
  return f.transient;
}

/**
 * A name ending in `authorization` (`Authorization`, `Proxy-Authorization` in any spelling of the dash; raw, quoted or
 * JSON-escaped once or more, with `:` or `=`) and its value, to the end of the line (a raw or escaped `\n`; a lone
 * `\r` does not end it), folded continuation lines (a line break, then a blank or a tab) included: a proxy may echo the CONNECT request, Proxy-Authorization included, in its
 * refusal. Group 1 is the name's end and the separator. The separators are those of `redactCredentials`
 * (errors/redact.ts), whose patterns that module does not export.
 */
const AUTHORIZATION =
  /(authorization\\*["']?[ \t]*(?::|=|\\u003a|\\u003d)[ \t]*)(?:[^\n\\]|\\[^n]|(?:\n|\\n)(?:[ \t]|\\t))*/gi;

/**
 * URL user info: after `//` (a proxy URL from HTTPS_PROXY in a tunnel error), and a bare `user:password@` (a proxy
 * value without a scheme): in a word with no `//` before its last `@` and a `:` there that does not start a path (an
 * e-mail address has no `:`; a Windows stack frame's `C:\app\node_modules\@aws-sdk` is a path).
 */
function withoutUserInfo(text: string): string {
  return text.replace(/\/\/[^\s/]*@/g, "//[REDACTED]@").replace(/[^\s"'<>]+/g, (word) => {
    const at = word.lastIndexOf("@");
    return at > 0 && word.lastIndexOf("//", at) < 0 && /:(?![\\/])/.test(word.slice(0, at))
      ? `[REDACTED]${word.slice(at)}`
      : word;
  });
}

/** What a text becomes when redacting it fails: the regex engine's stack ran out on a value of megabytes. */
const WITHHELD = "[text withheld: too large to redact]";

/** Credentials (Authorization values included), ARNs, account IDs and URL user info redacted; never throws. */
function redacted(text: string): string {
  try {
    return withoutUserInfo(redactAwsIds(redactCredentials(text).replace(AUTHORIZATION, "$1[REDACTED]")));
  } catch {
    return WITHHELD;
  }
}

/**
 * STS text as it may appear in a message: redacted, then control characters escaped (escaping first would join an
 * escape's hex digits to a following account ID, and the 12-digit rule would miss it).
 */
function stsText(text: string): string {
  return printable(redacted(text));
}

/** An AWS request id that is a UUID: kept whole (its last group may be 12 digits, which are not an account ID). */
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

/** A `$metadata` string (a request id) as it may appear in a message: a UUID as it is, anything else as `stsText`. */
function metadataText(text: string): string {
  return UUID.test(text) ? text : stsText(text);
}

/** String(v), or a placeholder for values that cannot be converted (a null-prototype object, a throwing toString). */
function safeString(v: unknown): string {
  try {
    return String(v);
  } catch {
    return "[unprintable value]";
  }
}

/**
 * The cause kept on an STS failure: name, redacted message, code and the primitive `$metadata` fields only. The
 * AWS SDK's own error holds `$response` (with the STS request's Authorization header), so it is not kept.
 */
function sanitisedCause(e: unknown): Error {
  const err = (e ?? {}) as StsErrorShape;
  const out = new Error(stsText(typeof err.message === "string" ? err.message : safeString(e)));
  out.name = typeof err.name === "string" ? stsText(err.name) : "Error";
  const stack = (e as { stack?: unknown })?.stack;
  if (typeof stack === "string") {
    // The first line repeats the raw message: it is rebuilt from the escaped one. The frames are redacted as one text
    // (a value folded over two lines is caught), then each line is escaped, the line breaks between frames kept.
    const frames = stack.indexOf("\n    at ");
    out.stack = `${out.name}: ${out.message}${frames < 0 ? "" : redacted(stack.slice(frames)).split("\n").map(printable).join("\n")}`;
  }
  const extra: Record<string, unknown> = {};
  const code = typeof err.code === "string" && err.code !== "" ? err.code : classify(e).code;
  if (code !== undefined) extra.code = stsText(code);
  if (typeof err.$fault === "string") extra.$fault = stsText(err.$fault);
  const m = err.$metadata;
  if (m && typeof m === "object") {
    const meta: Record<string, unknown> = {};
    for (const k of ["httpStatusCode", "requestId", "extendedRequestId", "attempts"] as const) {
      if (typeof m[k] === "string" || typeof m[k] === "number")
        meta[k] = typeof m[k] === "string" ? metadataText(m[k]) : m[k];
    }
    extra.$metadata = meta;
  }
  return Object.assign(out, extra);
}

function toCredentialsError(e: unknown): LPGCredentialsError {
  if (e instanceof LPGCredentialsError) return e;
  const err = (e ?? {}) as StsErrorShape;
  const status = stsStatus(e);
  const requestId = typeof err.$metadata?.requestId === "string" ? metadataText(err.$metadata.requestId) : undefined;
  const errorCode =
    status !== undefined && status >= 300 && typeof err.name === "string" ? stsText(err.name) : undefined;
  const message = typeof err.message === "string" ? stsText(err.message) : undefined;
  const what = [typeof err.name === "string" ? stsText(err.name) : undefined, message].filter(Boolean).join(": ");
  // esbuild's error for a require() left in an ESM bundle (best effort: other bundlers word it differently).
  const hint = message?.includes('Dynamic require of "')
    ? ` (a bundler put the AWS SDK's CommonJS code into an ESM bundle: keep @aws-sdk/credential-providers external)`
    : "";
  return new LPGCredentialsError(
    `Could not get AWS credentials${status ? ` (STS ${status})` : ""}${what ? `: ${what}` : ""}${requestId ? ` (request id ${requestId})` : ""}${hint}`,
    status,
    {
      cause: sanitisedCause(e),
      transient: stsTransient(e),
      ...(errorCode ? { errorCode } : {}),
      ...(requestId ? { requestId } : {}),
    },
  );
}
