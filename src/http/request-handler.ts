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
 * The client's pipeline for one LPG call (what Java's `LPGRequestHandler.makeRequest` does for the Java client): get
 * the credentials, sign and encrypt the payload, SigV4-sign the request, send it, map a non-2xx status to an error,
 * open the response envelope and hand the payload JSON on. Also the steps {@link LPGRequestHandler}, the Java class
 * partners call directly, shares with it: the fixed headers, {@link send} and {@link openResponse}.
 */
import { signRequest, type AwsCredentials } from "../aws/signer.js";
import type { CredentialsProvider } from "../aws/credentials.js";
import { SDK_VERSION, SDK_VERSION_HEADER_VALUE } from "../config/config.js";
import {
  LPGError,
  LPGInvalidResponseError,
  LPGTransportError,
  errorForStatus,
  withResponse,
} from "../errors/errors.js";
import { checkHttpStatus, httpResponse, sdkResponse, type LPGHttpResponse } from "./response.js";
import { decryptAndVerify, signAndEncrypt } from "../jose/envelope.js";
import type { SecurityKey, SecurityKeyProvider } from "../keys/keys.js";
import { parseJson, stringifyJson, syntaxCause, type JsonObject, type JsonValue } from "../wire/json.js";
import { classify, type NetFailure } from "./net-errors.js";
import type { Transport, TransportRequest, TransportResponse } from "./transport.js";

/** @internal */
export interface ClientRequestHandlerOptions {
  apiKey: string;
  region: string;
  credentials: CredentialsProvider;
  signingKey: SecurityKey;
  encryptionKey: SecurityKey;
  decryption: SecurityKeyProvider;
  verification: SecurityKeyProvider;
  transport: Transport;
  timeoutMs: number;
}

/** The content type of a request body (Java's `LPGHttpContent`), set after signing, so it is not signed (as Java). */
export const CONTENT_TYPE = "text/plain; charset=UTF-8";
/** Sent unsigned on every LPG request (the Java SDK 1.0.0 sends google-http-client's `Google-HTTP-Java-Client/<version> (gzip)`). */
export const USER_AGENT = `amazon-lpg-api-sdk-js/${SDK_VERSION} node/${process.version}`;
/** Header values the SDK sends must be visible ASCII (no spaces, controls or non-ASCII). */
export const VISIBLE_ASCII = /^[\x21-\x7E]+$/;
/** What a transport error's code or name must look like to appear in the error message (an identifier). */
const IDENTIFIER = /^[A-Za-z_$][\w$]{0,63}$/;

/** `yyyyMMdd'T'HHmmss'Z'` in UTC. */
export function amzDate(d: Date): string {
  return d
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
}

/**
 * A credential going into a header must be a visible-ASCII string, else a TypeError naming `what` (never the value).
 * Checked before anything is sent: fetch would refuse it with an error that quotes the value.
 * @internal
 */
export function requireHeaderValue(value: unknown, what: string): void {
  if (typeof value !== "string" || !VISIBLE_ASCII.test(value))
    throw new TypeError(`${what} contains characters that cannot be sent in a header (visible ASCII only)`);
}

/**
 * The request body: none for GET (a payload is ignored), `""` for a POST/PUT without a payload, else the sealed
 * (signed and encrypted) JSON text.
 * @internal
 */
export async function requestBody(
  method: string,
  json: string | undefined,
  seal: (json: string) => Promise<string>,
): Promise<string | undefined> {
  return method === "GET" ? undefined : json === undefined ? "" : seal(json);
}

/**
 * The client's request handler: one instance per client, holding its keys, credentials and transport.
 * @internal
 */
export class ClientRequestHandler {
  // A private field, so util.inspect / console.log of the handler (or of an object holding it) never shows the keys,
  // the API key or the credentials provider.
  readonly #o: ClientRequestHandlerOptions;

  constructor(options: ClientRequestHandlerOptions) {
    this.#o = options;
  }

  /**
   * Sends one request. `payload` undefined = no content (GET) or empty content (POST/PUT). The response JSON (the
   * decrypted `payload` claim, parsed losslessly) goes through `read`. Every error after the response arrived (status,
   * envelope, payload, `read`) carries the response info.
   */
  async call<T>(
    method: "GET" | "PUT" | "POST",
    url: string,
    payload: JsonObject | undefined,
    read: (json: JsonValue) => T | Promise<T>,
  ): Promise<T> {
    const json = payload === undefined ? undefined : stringifyJson(payload);
    const creds: AwsCredentials = await this.#o.credentials();
    // No token (undefined, null or "") is sent as none, as the signer does; any other value must be a header value.
    if (creds.sessionToken !== undefined && creds.sessionToken !== null && creds.sessionToken !== "")
      requireHeaderValue(creds.sessionToken, "The AWS session token");
    requireHeaderValue(creds.accessKeyId, "The AWS access key ID");
    const body = await requestBody(method, json, (j) => signAndEncrypt(j, this.#o.signingKey, this.#o.encryptionKey));
    const now = new Date();
    // signRequest adds x-amz-date (from `now`), the session token and authorization.
    const headers: Record<string, string> = { host: new URL(url).hostname, "x-api-key": this.#o.apiKey };
    const signed = await signRequest({
      method,
      url,
      headers,
      body,
      credentials: creds,
      region: this.#o.region,
      service: "execute-api",
      signingDate: now,
    });
    const sendHeaders: Record<string, string> = {
      ...signed,
      "x-amz-lpg-sdk-ver": SDK_VERSION_HEADER_VALUE,
      "user-agent": USER_AGENT,
    };
    if (body !== undefined) sendHeaders["content-type"] = CONTENT_TYPE;
    const res = await send(
      this.#o.transport,
      { method, url, headers: sendHeaders, ...(body !== undefined ? { body } : {}) },
      this.#o.timeoutMs,
    );
    return openResponse(res, (b) => decryptAndVerify(b, this.#o.decryption, this.#o.verification), read);
  }
}

/**
 * Sends `request` and returns the 2xx response, as a frozen copy read once from what the transport returned. A
 * transport failure becomes an LPGTransportError (an LPGError the transport throws passes through), a non-2xx status
 * the error class of its status ({@link errorForStatus}), and a response whose members cannot be read, a status that
 * is not an HTTP status ({@link checkHttpStatus}) or a body that is not a string an LPGInvalidResponseError without
 * response info. A `statusText` that is not a string counts as none. `timeoutMs` goes to the transport, which must
 * honour it: nothing here races the call.
 * @internal
 */
export async function send(
  transport: Transport,
  request: TransportRequest,
  timeoutMs: number,
): Promise<LPGHttpResponse> {
  let res;
  try {
    res = await transport(request, { timeoutMs });
  } catch (e) {
    if (e instanceof LPGError) throw e;
    const f = classify(e);
    throw new LPGTransportError(transportMessage(e, new URL(request.url), f), {
      cause: e,
      code: f.code,
      transient: f.transient,
      requestMayHaveBeenProcessed: f.sent,
    });
  }
  if (typeof res !== "object" || res === null) throw new LPGTransportError("Transport returned no response");
  // Each member is read once, here: a getter that throws, or gives another value on each read, cannot make the
  // status check, the error and the response info disagree.
  // Headers are taken as the Transport type declares them (copied by httpResponse).
  let status: unknown, statusText: unknown, headers: TransportResponse["headers"] | undefined, body: unknown;
  try {
    ({ status, statusText, headers, body } = res);
  } catch (e) {
    throw new LPGInvalidResponseError("Invalid response: the transport's response could not be read", { cause: e });
  }
  try {
    checkHttpStatus(status);
  } catch (e) {
    throw new LPGInvalidResponseError("Invalid response: the transport's status is not an HTTP status", { cause: e });
  }
  if (typeof body !== "string")
    throw new LPGInvalidResponseError("Invalid response: the transport's body is not a string");
  let snapshot: LPGHttpResponse;
  try {
    snapshot = httpResponse(status, typeof statusText === "string" ? statusText : "", headers, body);
  } catch (e) {
    // Copying the headers reads each one (a getter or a value's toString may throw).
    throw new LPGInvalidResponseError("Invalid response: the transport's headers could not be read", { cause: e });
  }
  if (status < 200 || status > 299) throw errorForStatus(status, snapshot.statusText, body, snapshot.headers);
  return snapshot;
}

/**
 * Opens the response envelope with `open`, parses the payload losslessly and returns what `read` makes of it. Every
 * error on the way (envelope, payload, `read`) carries the response info.
 * @internal
 */
export async function openResponse<T>(
  res: LPGHttpResponse,
  open: (body: string) => Promise<string>,
  read: (json: JsonValue) => T | Promise<T>,
): Promise<T> {
  try {
    const text = await open(res.body);
    let json: JsonValue;
    try {
      json = parseJson(text);
    } catch (e) {
      throw new LPGInvalidResponseError("Invalid response: the payload is not JSON", { cause: syntaxCause(e) });
    }
    return await read(json);
  } catch (e) {
    throw withResponse(e, sdkResponse(res));
  }
}

/** `host:port` of a URL (the default port when none is given; the host alone for a scheme without one). */
function hostPort(u: URL): string {
  const port = u.port || (u.protocol === "https:" ? "443" : u.protocol === "http:" ? "80" : "");
  return port ? `${u.hostname}:${port}` : u.hostname;
}

/**
 * `Request timed out (host:port)` / `Request failed (host:port): <code or error name>`. Never the error's message: it
 * can hold a file path, a URL with user info or a header value. The original error is the cause.
 * @internal
 */
export function transportMessage(e: unknown, u: URL, f: NetFailure): string {
  const where = hostPort(u);
  if (f.timeout) return `Request timed out (${where})${f.code ? `: ${f.code}` : ""}`;
  if (f.proxyStatus !== undefined)
    return `Request failed (${where}): the proxy refused the tunnel (HTTP ${f.proxyStatus})`;
  let name: unknown;
  try {
    name = typeof e === "object" && e !== null ? (e as { name?: unknown }).name : undefined;
  } catch {
    name = undefined; // a hostile error (a throwing getter, a revoked proxy) still gives an LPGTransportError
  }
  const detail = [f.code, name].find((x): x is string => typeof x === "string" && IDENTIFIER.test(x));
  return `Request failed (${where})${detail ? `: ${detail}` : ""}`;
}
