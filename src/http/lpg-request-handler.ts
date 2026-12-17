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
 * Java `LPGRequestHandler` (`RequestHandler.makeRequest`), for partners who call an LPG route themselves: the model
 * is encoded as the SDK sends it, signed and encrypted with a {@link MessageHandler}, SigV4-signed with an
 * {@link AWSSigner}, sent, a non-2xx status mapped as the client maps it, and the response opened and decoded.
 * Java's DTO classes are model names here (`"Application"`, ...).
 */
import type { AWSSigner } from "../aws/classes.js";
import { assertSendablePath } from "../aws/signer.js";
import { SDK_VERSION_HEADER_VALUE } from "../config/config.js";
import type { MessageHandler } from "../security/message.js";
import { nonNull } from "../util/non-null.js";
import { decode } from "../wire/codec.js";
import { toSchemaName, toWireJson, type ModelName } from "../wire/model-json.js";
import {
  CONTENT_TYPE,
  USER_AGENT,
  VISIBLE_ASCII,
  amzDate,
  openResponse,
  requestBody,
  requireHeaderValue,
  send,
} from "./request-handler.js";
import { DEFAULT_TIMEOUT_MS, fetchTransport, type Transport } from "./transport.js";

/** A header value with spaces allowed (an `Authorization` value has them): printable ASCII only. */
const PRINTABLE = /^[\x20-\x7E]+$/;

/** Java `HttpMethod`. */
export type HttpMethod = "GET" | "PUT" | "POST";

export interface LPGRequestHandlerOptions {
  /** Replaces fetch (see {@link Transport}). */
  transport?: Transport;
  /**
   * Deadline of the HTTP call in milliseconds: an integer from 1 to 2147483647 (default 20000). It bounds the
   * transport call only: the default transport enforces it over the whole call (redirects and body included), and a
   * custom transport must honour it (it is handed on, not raced). The signer and the message handler are not bounded
   * by it.
   */
  timeoutMs?: number;
}

/** URL.prototype's `href` getter: it throws for anything but a URL of this realm. */
const URL_HREF = (Object.getOwnPropertyDescriptor(URL.prototype, "href") as PropertyDescriptor).get as () => string;

/**
 * Java's public interface `com.amazon.lending.http.RequestHandler`: one low-level LPG call with signing and the
 * envelope; {@link LPGRequestHandler} implements it. Java's two `makeRequest` overloads (seven and five arguments)
 * are one method here, with model names instead of `Class<T>`; Java's network DTO types follow from the model names.
 */
export interface RequestHandler {
  /** Sends `payload` (a `requestType` model; undefined or null = no content) and returns a `responseType` model (default `requestType`). */
  makeRequest(
    url: string | URL,
    method: HttpMethod,
    payload: object | undefined | null,
    requestType: ModelName,
    responseType?: ModelName,
  ): Promise<unknown>;
}

/**
 * Java's `LPGRequestHandler`. Java's fourth constructor argument, an `HttpExceptionConverter`, is not taken: a
 * non-2xx status is always mapped as the client maps it. Nulls are refused at construction (Java's constructor takes
 * them and fails on the first request). As Java's, it sends the API key, the session token and the SigV4
 * signature to the URL it is given, whatever its scheme: pass an `https` LPG URL.
 */
export class LPGRequestHandler implements RequestHandler {
  readonly #mh: MessageHandler;
  readonly #signer: AWSSigner;
  readonly #apiKey: string;
  readonly #transport: Transport;
  readonly #timeoutMs: number;

  constructor(
    messageHandler: MessageHandler,
    awsSigner: AWSSigner,
    apiKey: string,
    options: LPGRequestHandlerOptions = {},
  ) {
    this.#mh = nonNull(messageHandler, "messageHandler");
    this.#signer = nonNull(awsSigner, "awsSigner");
    this.#apiKey = nonNull(apiKey, "apiKey");
    if (typeof apiKey !== "string" || !VISIBLE_ASCII.test(apiKey))
      throw new TypeError("apiKey must be visible ASCII (no spaces, control or non-ASCII characters)");
    const t = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isInteger(t) || t < 1 || t > 2147483647)
      throw new TypeError("timeoutMs must be an integer from 1 to 2147483647");
    this.#transport = options.transport ?? fetchTransport;
    this.#timeoutMs = t;
  }

  /**
   * Sends `payload` (a model of type `requestType`; undefined or null = no content; ignored for GET) and returns the
   * response as a model of type `responseType` (default `requestType`, as Java's 5-argument overload). The arguments
   * are checked before anything is sent, with the names of Java's `@NonNull` parameters. So is the URL: a TypeError
   * for anything but a primitive string or a `URL` of this realm (a `String` object included; for a URL from another
   * realm or a URL polyfill, pass its `href`), for a URL with user info (fetch refuses it), and for a URL string that
   * fetch would send with another path than written: a `.` or `..` segment (also `%2e`, `%2E`; fetch resolves it,
   * Java sends it as written), a tab, CR, LF or backslash, or text that is not `scheme://host/path`. Blanks and control
   * characters around the string are ignored, as `new URL` and Java's `java.net.URL` both trim them.
   */
  async makeRequest(
    url: string | URL,
    method: HttpMethod,
    payload: object | undefined | null,
    requestType: ModelName,
    responseType: ModelName = requestType,
  ): Promise<unknown> {
    nonNull(url, "url");
    nonNull(method, "httpMethod");
    if (method !== "GET" && method !== "PUT" && method !== "POST")
      throw new TypeError("Unsupported HTTP method: " + String(method));
    toSchemaName(nonNull(requestType, "clientRequestType"));
    const responseName = toSchemaName(nonNull(responseType, "clientResponseType"));
    let text: string;
    if (typeof url === "string") {
      text = url;
      // Trimmed as WHATWG URL parsing and java.net.URL trim it (code points up to U+0020 at either end).
      assertSendablePath(url.replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, ""));
    } else {
      // Read through URL.prototype's own getter, which only a real URL passes: any other object (a String object, an
      // object with a toString, or one with URL.prototype as its prototype) or a URL subclass with its own toString
      // would reach new URL() as text the path check never saw.
      try {
        text = Reflect.apply(URL_HREF, url, []) as string;
      } catch {
        throw new TypeError(
          "url must be a string or a URL (for a URL from another realm or a URL polyfill, pass its href)",
        );
      }
    }
    const u = new URL(text);
    if (u.username !== "" || u.password !== "") throw new TypeError("The URL must not contain user info");
    const json =
      payload === undefined || payload === null || method === "GET" ? undefined : toWireJson(payload, requestType);
    const body = await requestBody(method, json, (j) => this.#mh.signAndEncrypt(j));
    const now = new Date();
    const headers: Record<string, string> = {
      host: u.hostname,
      "x-amz-date": amzDate(now),
      "x-api-key": this.#apiKey,
      "x-amz-lpg-sdk-ver": SDK_VERSION_HEADER_VALUE,
      "user-agent": USER_AGENT,
    };
    const req = { method, url: u.href, headers, ...(body !== undefined ? { body } : {}) };
    headers.authorization = await this.#signer.generateSignature(req, now, "execute-api");
    // What the signer set must be sendable before fetch sees it (fetch's own error would quote the value).
    // An empty token is sent empty, as Java's signer sets it.
    if (headers["x-amz-security-token"] !== undefined && headers["x-amz-security-token"] !== "")
      requireHeaderValue(headers["x-amz-security-token"], "The AWS session token");
    if (typeof headers.authorization !== "string" || !PRINTABLE.test(headers.authorization)) {
      throw new TypeError("The signer's authorization value contains characters that cannot be sent in a header");
    }
    // As Java: the content type is set on the content, after signing, so it is not signed.
    if (body !== undefined) headers["content-type"] = CONTENT_TYPE;
    const res = await send(this.#transport, req, this.#timeoutMs);
    // decode reads a JSON null as an empty model, as Java (google-http-client reads JSON null as an empty instance).
    return openResponse(
      res,
      (b) => this.#mh.decryptAndVerify(b),
      (out) => decode(out, responseName),
    );
  }
}
