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
 * Classifies a network failure (from fetch, or from the AWS SDK's node:https request handler, the package
 * `@smithy/node-http-handler`) by the `code`s and names on its cause chain: a stable code for the transport error's
 * `code`, whether a retry may succeed, and whether the request provably never left (`sent: false`). TLS failures are
 * not transient, except a handshake timeout and the two TLS record errors reported as a reset (see STABLE_TRANSIENT).
 */
import { brand, hasBrand } from "../util/brand.js";

/** OpenSSL / Node certificate verification codes (tls.TLSSocket#authorizationError). */
const TLS_CERT_CODES: ReadonlySet<string> = new Set([
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_CRL",
  "UNABLE_TO_DECRYPT_CERT_SIGNATURE",
  "UNABLE_TO_DECRYPT_CRL_SIGNATURE",
  "UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY",
  "CERT_SIGNATURE_FAILURE",
  "CRL_SIGNATURE_FAILURE",
  "CERT_NOT_YET_VALID",
  "CERT_HAS_EXPIRED",
  "CRL_NOT_YET_VALID",
  "CRL_HAS_EXPIRED",
  "ERROR_IN_CERT_NOT_BEFORE_FIELD",
  "ERROR_IN_CERT_NOT_AFTER_FIELD",
  "ERROR_IN_CRL_LAST_UPDATE_FIELD",
  "ERROR_IN_CRL_NEXT_UPDATE_FIELD",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "CERT_CHAIN_TOO_LONG",
  "CERT_REVOKED",
  "INVALID_CA",
  "PATH_LENGTH_EXCEEDED",
  "INVALID_PURPOSE",
  "CERT_UNTRUSTED",
  "CERT_REJECTED",
  "HOSTNAME_MISMATCH",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

/** True for a TLS certificate code, or another TLS/SSL protocol error code (`ERR_TLS_*`, `ERR_SSL_*`). */
function isTlsCode(code: string): boolean {
  return TLS_CERT_CODES.has(code) || /^ERR_(TLS|SSL)_/.test(code);
}

/** @internal */
export interface NetFailure {
  /**
   * A stable code (the values of `LPGTransportErrorCode` in src/errors/errors.ts: ETIMEDOUT_CONNECT, ETIMEDOUT_READ,
   * ECONNRESET, ...), a TLS code, another code as reported, or undefined. The original error keeps the raw code.
   */
  code: string | undefined;
  /**
   * True only for known network failures, timeouts and a proxy's 5xx (the proxy could not reach the Lending Partner
   * Gateway (LPG) API).
   */
  transient: boolean;
  /** True for ETIMEDOUT_CONNECT and ETIMEDOUT_READ. */
  timeout: boolean;
  /**
   * Whether the request may have been sent. False only when the request provably never left: a connect-phase failure
   * (refused, DNS, connect timeout, a certificate or handshake failure, a proxy refusal) with no response hop before
   * it. True otherwise, unknown errors included: "may have been sent". Callers follow redirects themselves (fetch
   * `redirect: "manual"`) and pass every failure after a response through {@link markSent}: with automatic redirects a
   * failure on a later hop would look unsent.
   */
  sent: boolean;
  /** For EPROXY: the proxy's HTTP status. */
  proxyStatus?: number;
}

/** How deep a cause chain is read (and how many errors of an AggregateError): bounds the work on hostile chains. */
const MAX_CAUSE_DEPTH = 6;

/** Transient codes and the stable code each is reported as (a stable code maps to itself, so a re-read keeps it). */
const STABLE_TRANSIENT: ReadonlyMap<string, string> = new Map([
  ["UND_ERR_CONNECT_TIMEOUT", "ETIMEDOUT_CONNECT"],
  ["ERR_TLS_HANDSHAKE_TIMEOUT", "ETIMEDOUT_CONNECT"],
  ["ETIMEDOUT_CONNECT", "ETIMEDOUT_CONNECT"],
  ["UND_ERR_HEADERS_TIMEOUT", "ETIMEDOUT_READ"],
  ["UND_ERR_BODY_TIMEOUT", "ETIMEDOUT_READ"],
  ["ETIMEDOUT_READ", "ETIMEDOUT_READ"],
  ["ECONNRESET", "ECONNRESET"],
  ["EPIPE", "ECONNRESET"],
  ["UND_ERR_SOCKET", "ECONNRESET"],
  // A TLS record that fails its integrity check or has an invalid record type: bytes on the connection were corrupted
  // or injected (a broken middlebox or link), so the connection is unusable, as after a reset. Node 26 reports
  // OpenSSL's code; Node 24 reports the same failure as undici's "other side closed" (UND_ERR_SOCKET). These are the
  // two codes where Node 24 and 26 differ, so only they are mapped. Other TLS codes, including other record errors (a
  // bad length or version, a failed cipher operation) and the peer's bad_record_mac alert, keep their code and are not
  // transient.
  ["ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC", "ECONNRESET"],
  ["ERR_SSL_BAD_RECORD_TYPE", "ECONNRESET"],
  ["ECONNREFUSED", "ECONNREFUSED"],
  // Transient: getaddrinfo also reports a resolver that briefly fails to answer as ENOTFOUND, not only NXDOMAIN.
  ["ENOTFOUND", "ENOTFOUND"],
]);
/** Other transient network codes, reported as they are. */
const OTHER_TRANSIENT: ReadonlySet<string> = new Set([
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "ENETDOWN",
  "EHOSTDOWN",
  "ECONNABORTED",
]);
/** Codes that only a connection attempt or a DNS lookup reports, whatever the syscall. */
const PRE_CONNECT: ReadonlySet<string> = new Set(["ETIMEDOUT_CONNECT", "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);
/** In an `ERR_TLS_*` / `ERR_SSL_*` code: a failure only a handshake reports (certificate codes are in TLS_CERT_CODES). */
const HANDSHAKE_TLS =
  /HANDSHAKE|PROTOCOL_VERSION|UNSUPPORTED_PROTOCOL|NO_PROTOCOLS_AVAILABLE|NO_SHARED_CIPHER|NO_APPLICATION_PROTOCOL/;
/**
 * undici (`Proxy response (407) ...`) and Node's own proxy support for node:https (`https.Agent` `proxyEnv`:
 * `Failed to establish tunnel ... HTTP/1.1 407 ...`), as Node 24 and undici 7 word them.
 */
const PROXY = /Proxy response \((\d{3})\)|establish tunnel\b.{0,500}?\bHTTP\/[\d.]+ (\d{3})/;
/**
 * The connection timeout of `@smithy/node-http-handler`, Node's `connect <CODE> <address>` (syscall connect), a reset
 * during the TLS handshake (as Node 24 and `@smithy/node-http-handler` 4 word them).
 */
const CONNECT_PHASE = /did not establish a connection|^connect E[A-Z]+\b|before secure TLS connection was established/;
/** Set on an error raised after a response arrived (a later redirect hop, or the body): the request was sent. */
const SENT = brand("requestSent");

/**
 * Marks `e` as raised after a response arrived and returns the error to throw. The mark (non-enumerable, permanent)
 * goes on `e` itself, so pass only an error of this request (not a shared object such as a reused `signal.reason`);
 * what cannot carry it (a primitive, a frozen error, a revoked Proxy) is wrapped, keeping it as the `cause`. Never
 * throws.
 * @internal
 */
export function markSent(e: unknown): unknown {
  try {
    if (Object.isExtensible(e)) {
      Object.defineProperty(e, SENT, { value: true });
      return e;
    }
  } catch {
    // a revoked Proxy, or a trap that refuses the mark: wrap it instead
  }
  const out = new Error("Request failed after a response was received (the request was sent)", { cause: e });
  Object.defineProperty(out, SENT, { value: true });
  return out;
}

interface Level {
  name?: unknown;
  code?: unknown;
  cause?: unknown;
  message?: unknown;
  syscall?: unknown;
  errors?: unknown;
}

/**
 * The objects on the cause chain, outermost first, at most MAX_CAUSE_DEPTH. Stops at a level whose `cause` cannot be
 * read (a throwing getter, a revoked Proxy): classification must not replace the real failure with a new error.
 */
function* causes(e: unknown): Generator<Level> {
  let cur = e;
  for (let d = 0; d < MAX_CAUSE_DEPTH && typeof cur === "object" && cur !== null; d++) {
    yield cur as Level;
    try {
      cur = (cur as Level).cause;
    } catch {
      return;
    }
  }
}

/**
 * Whether `e` (or its cause chain) was marked by {@link markSent}: raised after a response arrived. Never throws.
 * @internal
 */
export function isSent(e: unknown): boolean {
  for (const o of causes(e)) {
    try {
      if (hasBrand(o, SENT)) return true;
    } catch {
      return false;
    }
  }
  return false;
}

/** A connect-phase sign on one error: a connect or DNS syscall, or a connect-phase message. */
function connectSign(o: Level): boolean {
  if (o.syscall === "connect" || o.syscall === "getaddrinfo") return true;
  return typeof o.message === "string" && CONNECT_PHASE.test(o.message);
}

/**
 * Classifies the cause chain of a network failure (the raw error, not an `LPGTransportError`); never throws: a level
 * whose members cannot be read ends the walk. The code is the outermost one. Connect-phase and proxy signs count on
 * the level that gave the code and below it, until a level with a different code of its own: that and everything
 * under it is another failure (an earlier attempt), so a reset reported over an older connect failure stays "may
 * have been sent". The errors of an AggregateError (Node trying each IPv4 and IPv6 address of the host) count on its
 * level.
 *
 * A request timer's `TimeoutError` without a connect-phase sign is ETIMEDOUT_READ (undici reports a hung connect
 * first, with its 10 s connect timeout; with an SDK request timeout (`timeoutMs`) under 10 s a hung connect is
 * ETIMEDOUT_READ too), as is an `ETIMEDOUT` outside `connect` (a TCP retransmission timeout on an open connection). A
 * proxy's 5xx (it could not reach the LPG API) is transient; its other refusals are not. Unknown errors are not
 * transient and may have been sent.
 * @internal
 */
export function classify(e: unknown): NetFailure {
  let code: string | undefined;
  let timeout = false;
  let connectPhase = false;
  let proxyStatus: number | undefined;
  let foreign = false; // at or below a level with a different code: another failure
  for (const o of causes(e)) {
    try {
      if (o.name === "TimeoutError") timeout = true;
      const own = typeof o.code === "string" && o.code !== "" ? o.code : undefined;
      if (code === undefined && own !== undefined) {
        code = own;
        connectPhase = false; // a sign above the code's level does not count
        proxyStatus = undefined;
      } else if (own !== undefined && own !== code) {
        foreign = true;
      }
      if (foreign) continue;
      const inner = Array.isArray(o.errors) ? o.errors.slice(0, MAX_CAUSE_DEPTH) : [];
      if (connectSign(o) || inner.some((x) => typeof x === "object" && x !== null && connectSign(x as Level)))
        connectPhase = true;
      const m = proxyStatus === undefined && typeof o.message === "string" ? PROXY.exec(o.message) : null;
      if (m) proxyStatus = Number(m[1] ?? m[2]);
    } catch {
      break;
    }
  }
  // Sent unless provably unsent; a response before the failure (a redirect hop, the body) always means sent.
  const responded = isSent(e);
  const sentUnless = (provablyUnsent: boolean) => responded || !provablyUnsent;
  if (proxyStatus !== undefined) {
    return { code: "EPROXY", transient: proxyStatus >= 500, timeout: false, sent: sentUnless(true), proxyStatus };
  }
  const stable = code === undefined ? undefined : STABLE_TRANSIENT.get(code);
  if (code !== undefined && stable === undefined && isTlsCode(code)) {
    const unsent = connectPhase || TLS_CERT_CODES.has(code) || HANDSHAKE_TLS.test(code);
    return { code, transient: false, timeout: false, sent: sentUnless(unsent) };
  }
  let c: string | undefined;
  if ((timeout && code === undefined) || code === "ETIMEDOUT")
    c = connectPhase ? "ETIMEDOUT_CONNECT" : "ETIMEDOUT_READ";
  else if (stable !== undefined) c = stable;
  else if (code !== undefined && OTHER_TRANSIENT.has(code)) c = code;
  if (c !== undefined) {
    return {
      code: c,
      transient: true,
      timeout: c.startsWith("ETIMEDOUT"),
      sent: sentUnless(connectPhase || PRE_CONNECT.has(c)),
    };
  }
  return { code, transient: false, timeout: false, sent: sentUnless(connectPhase) };
}
