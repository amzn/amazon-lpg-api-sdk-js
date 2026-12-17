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
/** HTTP transport: the native-fetch default ({@link fetchTransport}) and the transport interface. */
import { AsyncLocalStorage } from "node:async_hooks";
import { subscribe } from "node:diagnostics_channel";
import { LPGInvalidResponseError } from "../errors/errors.js";
import { httpResponse } from "./response.js";
import { classify, isSent, markSent } from "./net-errors.js";

/** One HTTP request as the SDK sends it (signed, with the encrypted body); see {@link Transport}. */
export interface TransportRequest {
  method: "GET" | "PUT" | "POST";
  url: string;
  /**
   * Lower-case header names. Includes `host` (the signed, bare host name). **Holds credentials**: `authorization`,
   * `x-api-key` and `x-amz-security-token`; never log it or keep it on an error you throw.
   */
  headers: Record<string, string>;
  /** Absent for GET; `""` for an empty POST/PUT body. */
  body?: string | undefined;
}

/** The HTTP response a {@link Transport} returns (any status; the SDK maps non-2xx statuses to errors). */
export interface TransportResponse {
  status: number;
  statusText: string;
  /** Lower-case header names (a repeated header's values joined with `, `). */
  headers: Record<string, string>;
  body: string;
}

/**
 * Sends one request; `timeoutMs` bounds the whole call (redirects included), and a custom transport must honour it: the
 * SDK hands it on and does not race the call, so one that ignores it can wait forever. Resolve with the final response,
 * whatever its status, with lower-case header names; reject only when no complete final response arrived. An `LPGError`
 * thrown here reaches the caller unchanged. The request handler wraps any other error in an `LPGTransportError`, whose
 * `requestMayHaveBeenProcessed` is `false` only when the error or its `cause` chain shows a connect-phase failure: a
 * `code` such as ECONNREFUSED, ENOTFOUND, EAI_AGAIN, UND_ERR_CONNECT_TIMEOUT or a TLS certificate or handshake error, a
 * `syscall` of `"connect"` or `"getaddrinfo"`, or a connect-phase or proxy-refusal message (the full rule: `classify`
 * in `net-errors.ts`). So once any response bytes arrived (a redirect hop, part of the body), throw a new error of your
 * own whose `code` is not a connect-phase one (for example `ECONNRESET`), with no `syscall`, no `cause` and your own
 * message.
 */
export type Transport = (request: TransportRequest, options: { timeoutMs: number }) => Promise<TransportResponse>;

/**
 * The default `timeoutMs`, used by the client and the request handler: 20 s for the whole call, the value of
 * google-http-client's default connect and read timeouts (20 s each, per phase), which the Java SDK 1.0.0 does not
 * override.
 * @internal
 */
export const DEFAULT_TIMEOUT_MS = 20_000;
/** Largest response body read (after content decoding), in bytes. */
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
/** Includes 308: google-http-client 1.47.1, the version the Java SDK 1.0.0 uses, follows it. */
const FOLLOWED = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 10;
const MAX_TIMEOUT_MS = 2_147_483_647; // the largest timer delay Node keeps
/** Dropped on every followed hop; also `content-type` when a 303 turns the request into a GET without a body. */
const ALWAYS_DROPPED: ReadonlySet<string> = new Set(["authorization"]);
const BODY_HEADERS: ReadonlySet<string> = new Set([...ALWAYS_DROPPED, "content-type"]);
/**
 * Hosts treated as local gateways: a plain http redirect is followed only on them (local gateways and tests; the
 * client accepts an http base URL only on them).
 * @internal
 */
export const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "[::1]", "localhost"]);

/** `headers` without the names in `drop`, compared in lower case (a caller may pass any case); own data members. */
function without(headers: Record<string, string>, drop: ReadonlySet<string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([k]) => !drop.has(k.toLowerCase())));
}

/**
 * The charset label of a Content-Type, or undefined.
 * @internal
 */
export function charsetOf(contentType: string | undefined): string | undefined {
  const m = /;\s*charset\s*=\s*("?)([^";\s]+)\1/i.exec(contentType ?? "");
  return m?.[2];
}

/** Decodes body bytes with the declared charset (WHATWG labels), UTF-8 when none or unknown. Never throws. */
function decodeBody(bytes: Uint8Array, contentType: string | undefined): string {
  try {
    return new TextDecoder(charsetOf(contentType) ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/** Reads at most {@link MAX_RESPONSE_BYTES}; a larger body is an LPGInvalidResponseError carrying the response info. */
async function readCapped(res: Response, headers: Record<string, string>): Promise<Uint8Array> {
  const declared = Number(headers["content-length"] ?? "");
  const tooLarge = () =>
    new LPGInvalidResponseError(`Invalid response: the body exceeds ${MAX_RESPONSE_BYTES} bytes`, {
      response: httpResponse(res.status, res.statusText, headers, ""),
    });
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES && headers["content-encoding"] === undefined) {
    await res.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
  if (!res.body) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

/** Set by fetch itself (`host` with the port; `content-length` from the body). */
const FETCH_SETS: ReadonlySet<string> = new Set(["host", "content-length"]);

/** `value[key]`, or undefined when `value` is not an object or reading it throws. */
function member(value: unknown, key: string): unknown {
  try {
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The diagnostics channel (`node:diagnostics_channel`, Node's publish/subscribe hooks) on which undici, the HTTP client
 * inside Node's fetch, publishes each failed connection attempt (`{ connectParams, connector, error }`), synchronously,
 * in the async context of the code that started the attempt (the request whose dispatch made undici connect).
 */
const CONNECT_ERROR_CHANNEL = "undici:client:connectError";
/**
 * The code undici 7.30.5 and 8.6.0 give a CONNECT that the proxy closed without an answer (`ProxyConnectionError`).
 * Remove {@link onConnectError} once every supported Node bundles undici 7.30.5 (7.x) or 8.6.0 or later.
 */
const TUNNEL_CLOSED = "UND_ERR_PRX_CONN";
/** Set (to `true`) in the async context of this transport's own fetch calls, and so of the connections they start. */
const ownCall = new AsyncLocalStorage<true>();
let subscribed = false;

/**
 * Applies undici 8.6.0's fix for a proxy that closes the connection instead of answering the CONNECT (the request that
 * opens a tunnel through the proxy), to the connection attempts this transport's own calls start ({@link ownCall}).
 * The undici that Node 24 bundles (7.x) reports that as a `SocketError` (`UND_ERR_SOCKET`), which it treats as
 * recoverable: it keeps the request queued and reconnects at once, without end (thousands of CONNECTs a second), even
 * after fetch has rejected at the deadline, because an abort reaches a queued request only once it gets a connection.
 * undici publishes the error on this channel before it reads `error.code` to decide whether to reconnect, so re-coded
 * as {@link TUNNEL_CLOSED}, the error fails the requests queued on that connection at the first CONNECT. Only
 * `UND_ERR_SOCKET`: undici 7 raises it on an open connection, so on a connection attempt it means the CONNECT failed.
 * Never throws (diagnostics_channel would rethrow an exception here as an uncaught one).
 */
function onConnectError(message: unknown): void {
  try {
    if (ownCall.getStore() !== true) return;
    const error = member(message, "error");
    if (member(error, "code") !== "UND_ERR_SOCKET") return;
    // `member` read a code, so `error` is an object.
    (error as { code: string }).code = TUNNEL_CLOSED;
  } catch {
    // a frozen or hostile message: leave it as it is
  }
}

/** Subscribes {@link onConnectError} on the first call, for the life of the process. */
function subscribeOnce(): void {
  if (!subscribed) {
    subscribe(CONNECT_ERROR_CHANNEL, onConnectError);
    subscribed = true;
  }
}

/**
 * A fetch failure caused by a CONNECT that the proxy closed without an answer ({@link TUNNEL_CLOSED}) becomes a reset
 * during the connect (`ECONNRESET`, syscall `connect`): the request never reached the server. Java reports the same
 * proxy as "Unexpected end of file from server" after one CONNECT. Other failures are returned as they are.
 */
function tunnelFailure(e: unknown): unknown {
  if (member(member(e, "cause"), "code") !== TUNNEL_CLOSED) return e;
  return Object.assign(
    new Error("The proxy closed the connection without answering the CONNECT request (no tunnel was established)", {
      cause: e,
    }),
    {
      code: "ECONNRESET",
      syscall: "connect",
    },
  );
}

async function once(req: TransportRequest, signal: AbortSignal): Promise<TransportResponse> {
  subscribeOnce();
  let res: Response;
  try {
    res = await ownCall.run(true, () =>
      fetch(req.url, {
        method: req.method,
        headers: without(req.headers, FETCH_SETS),
        body: req.body,
        redirect: "manual",
        signal,
      }),
    );
  } catch (e) {
    throw tunnelFailure(e);
  }
  // Own data members, also for a `__proto__` header.
  const out: Record<string, string> = Object.fromEntries(res.headers);
  let bytes: Uint8Array;
  try {
    bytes = await readCapped(res, out);
  } catch (e) {
    throw markSent(e);
  }
  return { status: res.status, statusText: res.statusText, headers: out, body: decodeBody(bytes, out["content-type"]) };
}

/**
 * {@link once}, and for a GET one silent re-send when an open connection was reset or closed (ECONNRESET) before the
 * response headers arrived, as the JDK's HttpURLConnection re-sends a request that is not streamed
 * (sun.net.www.http.HttpClient.parseHTTPHeader). google-http-client streams POST and PUT, so Java never re-sends
 * them, and neither does this. A timeout is not re-sent (the JDK does not retry a SocketTimeoutException), nor a
 * failure after the response headers arrived. The first attempt may have reached the server, so a failure of the
 * re-send counts as sent too.
 */
async function onceOrResend(req: TransportRequest, signal: AbortSignal): Promise<TransportResponse> {
  try {
    return await once(req, signal);
  } catch (e) {
    // Not a reset during connect or the TLS handshake (`sent: false`: the request never left), not one after the
    // response headers (`isSent`), and not when this call's own deadline ended it, whatever the code says.
    const f = classify(e);
    if (req.method !== "GET" || f.code !== "ECONNRESET" || !f.sent || isSent(e) || signal.aborted) throw e;
    try {
      return await once(req, signal);
    } catch (again) {
      throw markSent(again);
    }
  }
}

/**
 * Whether a redirect from `from` to `to` may be followed: only within the same origin (scheme, host and port), over
 * https, or over http on a loopback host; never to a URL with user info.
 * @internal
 */
export function followable(from: URL, to: URL): boolean {
  if (to.username !== "" || to.password !== "" || to.origin !== from.origin) return false;
  return to.protocol === "https:" || (to.protocol === "http:" && LOOPBACK_HOSTS.has(to.hostname));
}

/**
 * The default transport (native fetch), exported so a wrapping transport can delegate to it (a wrapper sees the request
 * headers, which hold credentials: see {@link TransportRequest.headers}). Native `fetch`, so `HTTPS_PROXY` / `NO_PROXY`
 * (with `NODE_USE_ENV_PROXY=1`), `setGlobalDispatcher` and `NODE_EXTRA_CA_CERTS` apply (`NODE_USE_ENV_PROXY` and
 * `NODE_EXTRA_CA_CERTS` are read at process start), process-wide, as with any use of Node's global fetch; one deadline
 * of `timeoutMs` per call, redirects and body included (Node's fetch is built on undici, whose connect timeout is 10 s:
 * with a `timeoutMs` under 10 s, a hung connect ends as a read timeout, counted as possibly sent; so does a CONNECT
 * that a proxy holds open, whatever the `timeoutMs`); no retries, except one silent re-send of a GET whose connection
 * was reset before the response headers (as the JDK). A proxy that ends the connection instead of answering the
 * CONNECT fails the call after one CONNECT, with `ECONNRESET` (never sent), as Java does; Node 24's fetch alone would
 * reconnect without end. For that, from its first call on, the transport changes the `code` of that one error (undici
 * 8.6.0's fix, which Node 24's undici lacks) on the connection attempts started inside its own calls (with the
 * default dispatcher, other fetch or undici requests in the process are untouched unless started inside an SDK call;
 * see the README, "Proxies"). A proxy that resets the connection (RST) is a reset like any other: a GET is re-sent
 * once. Redirects as the Java SDK 1.0.0 (google-http-client 1.47.1):
 * 301, 302, 303, 307 and 308 with a Location are followed (up to 10 times) without the Authorization header (any
 * case); 301, 302, 307 and 308 keep the method and body, and a 303 becomes a GET without a body; other 3xx are
 * returned as they are. A Location that is empty or names the same URL is followed too, so one call can send a POST
 * up to 11 times to the same URL (the first send and 10 hops), as google-http-client does (LPG does not redirect).
 * Unlike Java:
 * - only redirects within the same origin (scheme, host and port) are followed, over https (plain http only on a
 *   loopback host, for local gateways and tests), so no request, credential or body goes to another server and no
 *   other server's answer is returned as LPG's; a redirect to another origin (another scheme included: `http:`,
 *   `data:`, ...) or to a URL with user info is returned as the 3xx;
 * - the body is capped at 16 MiB after content decoding (LPGInvalidResponseError, with the status and headers) and
 *   decoded with the declared charset (WHATWG labels: `iso-8859-1` decodes as windows-1252), UTF-8 when none or an
 *   unknown one.
 * Nothing is logged.
 */
export const fetchTransport: Transport = async (request, { timeoutMs }) => {
  // AbortSignal.timeout takes an integer up to 2^32 - 1 and a timer fires at once above 2^31 - 1: refuse both.
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new TypeError(`timeoutMs must be an integer from 1 to ${MAX_TIMEOUT_MS}`);
  }
  let req = request;
  const signal = AbortSignal.timeout(timeoutMs);
  for (let i = 0; ; i++) {
    let res: TransportResponse;
    try {
      res = await onceOrResend(req, signal);
    } catch (e) {
      // After a response hop, the server has seen the request (it may have processed a POST before a 303/307).
      throw i > 0 ? markSent(e) : e;
    }
    const location = res.headers["location"];
    if (!FOLLOWED.has(res.status) || location === undefined || i >= MAX_REDIRECTS) return res;
    const from = new URL(req.url);
    let next: URL;
    try {
      next = new URL(location, from);
    } catch {
      return res;
    }
    if (!followable(from, next)) return res;
    const headers = without(req.headers, res.status === 303 ? BODY_HEADERS : ALWAYS_DROPPED);
    req = res.status === 303 ? { method: "GET", url: next.href, headers } : { ...req, url: next.href, headers };
  }
};
