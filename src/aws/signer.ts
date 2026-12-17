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
 * SigV4 for Lending Partner Gateway (LPG) requests with @smithy/signature-v4, configured to reproduce the Java SDK's
 * signer (com.amazon.lending.aws.impl.AWSSigV4Signer): only the headers host (bare host name, no port),
 * content-type, x-amz-date, x-amz-security-token and x-api-key are signed, each when present (see SIGNABLE_HEADERS);
 * the raw path is signed once-encoded; no x-amz-content-sha256 header is sent or signed. Checked against the version
 * of `@smithy/signature-v4` in package-lock.json: the vectors in test/vectors/signer.json pin its output.
 */
import { SignatureV4 } from "@smithy/signature-v4";
import { NodeSha256 } from "./sha256.js";

/**
 * The only header names signed, when present (Java AWSSigV4Signer.SIGNED_HEADER_LIST). Java's signer signs
 * content-type when the request has it, and so does this one; the SDK's own requests set content-type after signing,
 * as the Java client does, so the SDK's requests never have it signed.
 */
const SIGNABLE_HEADERS: readonly string[] = ["host", "content-type", "x-amz-date", "x-amz-security-token", "x-api-key"];

/** AWS credentials to sign with (a session token when they are temporary, as from AWS STS). */
export interface AwsCredentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
  readonly expiration?: Date;
}

/** @internal */
export interface SignInput {
  /**
   * The method, upper-cased for the signature, as the Java SDK's signer does (Java SDK 1.0.0,
   * src/main/java/com/amazon/lending/aws/impl/AWSSigV4Signer.java): `patch` is signed as `PATCH`, so the transport
   * must send it upper-cased (fetch sends `patch` as written; the SDK's own requests use GET, POST and PUT). signRequest
   * throws a TypeError for a method that is not a string or not an HTTP token.
   */
  readonly method: string;
  /**
   * Full URL. Its raw path is signed as given (once-encoded), so the transport must send exactly that path; LPG paths
   * are ASCII; dot segments are signed as written, as Java (see {@link rawPath} and {@link assertSendablePath}). The
   * query is decoded and re-encoded the standard SigV4 way. For the queries the SDK builds for LPG (plain keys, values
   * encoded with `URLSearchParams`) that is the canonical query Java's signer produces (it URL-encodes each raw value;
   * the test vectors pin this, with Java's STS AssumeRole query as one more query-encoding case); the transport sends
   * the query as built. STS calls themselves are signed by the AWS SDK, not by this signer.
   */
  readonly url: string;
  /**
   * Headers to send. Only the signable ones are signed, and only those present (as Java): LPG needs `host` signed, so
   * the SDK always passes it; content-type is signed when present (see SIGNABLE_HEADERS). A caller's
   * `authorization`, `x-amz-date`, `date` and `x-amz-content-sha256` are dropped: the signature's own `authorization`
   * and `x-amz-date` (from `signingDate`) are returned instead, and the body is always hashed.
   */
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly credentials: AwsCredentials;
  readonly region: string;
  readonly service: string;
  readonly signingDate: Date;
}

/** An HTTP method token (RFC 9110 `token`): fetch refuses any other method text. */
const METHOD_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/**
 * `scheme://authority` and the raw path (group 1) of an absolute URL. A host is required: with none (`https:///a/b`),
 * URL parsing takes `a` as the host and sends `/b`.
 */
const ABSOLUTE_URL = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#]+([^?#]*)/;
/** A `.` or `..` path segment, also written `%2e` / `%2E` (WHATWG URL parsing reads each as a dot segment). */
const DOT_SEGMENT = /(?<=\/)(?:\.|%2e){1,2}(?=\/|$)/i;

/**
 * Returns the headers to send (lower-case names): the input's (less `authorization`, `x-amz-date`, `date` and
 * `x-amz-content-sha256`), plus x-amz-date, x-amz-security-token (with a session token) and authorization. A query key
 * `__proto__` is refused (TypeError): SignatureV4 cannot sign it as an ordinary key.
 * @internal
 */
export async function signRequest(input: SignInput): Promise<Record<string, string>> {
  const written: unknown = input.method; // plain JS may pass anything
  if (typeof written !== "string") {
    throw new TypeError(`The method must be a string (got ${written === null ? "null" : typeof written})`);
  }
  if (!METHOD_TOKEN.test(written)) throw new TypeError(`Not an HTTP method: ${JSON.stringify(written)}`);
  const method = written.toUpperCase();
  const path = rawPath(input.url);
  const url = new URL(input.url);
  // One SignatureV4 per call: it is stateless here, and the credentials may rotate between calls.
  const signer = new SignatureV4({
    service: input.service,
    region: input.region,
    credentials: {
      accessKeyId: input.credentials.accessKeyId,
      secretAccessKey: input.credentials.secretAccessKey,
      ...(input.credentials.sessionToken ? { sessionToken: input.credentials.sessionToken } : {}),
    },
    sha256: NodeSha256,
    uriEscapePath: false,
    applyChecksum: false,
  });
  // Null-prototype maps: a header or query key named `__proto__` or `constructor` is an ordinary key.
  const headers: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [k, v] of Object.entries(input.headers)) {
    // A caller's payload hash would replace the body hash in the signature.
    if (k.toLowerCase() !== "x-amz-content-sha256") headers[k.toLowerCase()] = v;
  }
  const unsignableHeaders = new Set(Object.keys(headers).filter((h) => !SIGNABLE_HEADERS.includes(h)));
  // Decoded parameters; SignatureV4 encodes them canonically (standard SigV4; equal to Java's canonical query for the
  // queries the SDK builds). The path, by contrast, is signed from the raw text (rawPath), as Java does (getRawPath()).
  // Java's quirks on query shapes the SDK never sends (pairs sorted whole, `~` and empty values) are not reproduced.
  const query: Record<string, string | string[]> = Object.create(null) as Record<string, string | string[]>;
  for (const [k, v] of url.searchParams) {
    if (k === "__proto__") throw new TypeError("A query key __proto__ cannot be signed");
    const prev = query[k];
    query[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v];
  }
  const signed = await signer.sign(
    {
      method,
      protocol: url.protocol,
      hostname: url.hostname,
      path,
      query,
      headers,
      body: input.body ?? "",
    },
    { signingDate: input.signingDate, unsignableHeaders },
  );
  return signed.headers;
}

/**
 * The path as sent, like google-http-client's GenericUrl.getRawPath() in Java (the path rebuilt from its decoded
 * segments, each re-escaped with CharEscapers.escapeUriPath) for the ASCII paths the SDK builds (the vectors cover
 * spaces, `%20` and unreserved characters): taken from the URL text; spaces, control characters, non-ASCII and the
 * characters WHATWG URL parsing (which fetch uses) percent-encodes in a path (`"`, `<`, `>`, `^`, backtick, `{`, `}`)
 * are percent-encoded (UTF-8, upper-case hex), as both the sent URL and escapeUriPath have them (`|`, `[` and `]`,
 * which fetch sends as written, are signed as written; escapeUriPath writes `%7C`, `%5B` and `%5D`); existing escapes
 * are kept as written (the SDK's path builder writes only upper-case escapes of characters that escapeUriPath escapes,
 * which its re-escaping keeps as they are); an empty path is "/". Throws a TypeError for text that is not an absolute
 * URL with a non-empty authority (one whose authority has no host, such as `https://u@/p`, passes here and is refused
 * by `new URL` in signRequest), or that URL parsing would change before sending: a tab, CR or LF (stripped), a
 * backslash (read as `/`), a trailing blank (trimmed; a leading one is not an absolute URL), or a lone surrogate. Dot
 * segments are signed as written, as Java's signer signs them (the SDK never builds one; see {@link assertSendablePath}
 * for a request that fetch is to send).
 * @internal
 */
export function rawPath(url: string): string {
  const path = checkedUrl(url)[1];
  const encoded = path.replace(/[^\x21-\x7E]|["<>^`{}]/gu, encodeURIComponent);
  return encoded === "" ? "/" : encoded;
}

/** {@link ABSOLUTE_URL}'s match for `url`, after the checks {@link rawPath} documents (TypeError). */
function checkedUrl(url: string): RegExpExecArray {
  const m = ABSOLUTE_URL.exec(url);
  if (m === null) throw new TypeError("Not an absolute URL (scheme://host/path)");
  const bad = /[\t\n\r\\]|[\x00-\x20]$|\p{Surrogate}/u.exec(url);
  if (bad !== null)
    throw new TypeError(`URL cannot be signed as sent: ${JSON.stringify(bad[0])} at index ${bad.index}`);
  return m;
}

/**
 * Throws a TypeError for a URL that fetch would not send with the path signRequest signs: what {@link rawPath}
 * refuses, and a `.` or `..` path segment, also written `%2e` / `%2E`. WHATWG URL parsing, which fetch uses, resolves
 * dot segments away before sending (`/a/../b` is sent as `/b`), while signRequest signs the path as written, as Java's
 * signer does. Contract for the SDK's request path that sends with fetch: call this on a URL before anything else
 * is done with it, so such a request fails before anything is sent. The SDK never builds such a path itself.
 * @internal
 */
export function assertSendablePath(url: string): void {
  const m = checkedUrl(url);
  const path = m[1];
  const dot = DOT_SEGMENT.exec(path);
  if (dot !== null) {
    const at = m[0].length - path.length + dot.index;
    throw new TypeError(`URL path would change when sent: dot segment ${JSON.stringify(dot[0])} at index ${at}`);
  }
}
