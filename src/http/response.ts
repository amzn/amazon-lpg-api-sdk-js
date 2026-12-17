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
 * The HTTP response an SDK error keeps (status line, lower-case headers; headers and body hidden from logs), and its
 * `Retry-After` in seconds.
 */

/** The HTTP response an error was built from (status line, lower-case headers, body as received). */
export interface LPGHttpResponse {
  /** A three-digit integer (100 to 999). */
  readonly status: number;
  readonly statusText: string;
  /**
   * Lower-case header names. A plain object: look a header up by its lower-case name (or with `Object.hasOwn`), as
   * inherited members such as `constructor` are not headers. Not enumerable on a response the SDK built, like `body`,
   * so logging an error (whose `cause` is its response) does not print every header; for the same reason a spread
   * (`{...response}`), `Object.keys`, `structuredClone` and `JSON.stringify` leave it out: read `response.headers`.
   */
  readonly headers: Readonly<Record<string, string>>;
  /**
   * The body as received. May hold sensitive text (an API Gateway 403 quotes the signed request). Not enumerable, so
   * the default `console.log` / `util.inspect` and `JSON.stringify` do not print it (`util.inspect` with `showHidden`,
   * `console.log("%o", ...)` and `Object.getOwnPropertyNames` still reach it).
   */
  readonly body: string;
}

/**
 * Header names lower-cased into a plain object (it logs as `{...}`); defineProperty keeps `__proto__` an own member,
 * configurable so a second casing of a name (only in a caller-built map) replaces the first.
 */
function lowerHeaders(h: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (h) {
    for (const [k, v] of Object.entries(h)) {
      Object.defineProperty(out, k.toLowerCase(), { value: String(v), enumerable: true, configurable: true });
    }
  }
  return out;
}

/** The responses {@link httpResponse} built; {@link sdkResponse} normalises any other. */
const BUILT = new WeakSet<LPGHttpResponse>();

/**
 * Throws a TypeError unless `status` is an HTTP status: a three-digit integer, 100 to 999 (a plain-JS caller may pass
 * `"503"` or nothing). Statuses from 600 up are not defined, but a server can send one; the SDK reports it as an
 * unknown error rather than throwing.
 * @internal
 */
export function checkHttpStatus(status: unknown): asserts status is number {
  if (typeof status !== "number" || !Number.isInteger(status) || status < 100 || status > 999) {
    const got = typeof status === "number" ? String(status) : typeof status;
    throw new TypeError(`An HTTP status must be an integer from 100 to 999 (got ${got})`);
  }
}

/**
 * Builds the frozen {@link LPGHttpResponse} (headers lower-cased; headers and body not enumerable). Throws a
 * TypeError for a status that is not an HTTP status ({@link checkHttpStatus}).
 * @internal
 */
export function httpResponse(
  status: number,
  statusText: string,
  headers: Readonly<Record<string, string>> | undefined,
  body: string,
): LPGHttpResponse {
  checkHttpStatus(status);
  const r = { status, statusText, headers: Object.freeze(lowerHeaders(headers)), body };
  Object.defineProperty(r, "headers", { enumerable: false });
  Object.defineProperty(r, "body", { enumerable: false });
  BUILT.add(Object.freeze(r));
  return r;
}

/**
 * `r` if {@link httpResponse} built it, else the same response normalised as it builds one (a TypeError for a status
 * that is not an HTTP status).
 * @internal
 */
export function sdkResponse(r: LPGHttpResponse): LPGHttpResponse {
  return BUILT.has(r) ? r : httpResponse(r.status, r.statusText, r.headers, r.body);
}

/** RFC 9110 IMF-fixdate, the HTTP-date form servers send (`Wed, 21 Oct 2015 07:28:00 GMT`). */
const IMF_FIXDATE =
  /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/** The time an IMF-fixdate names, or NaN (it must be a real date: `31 Feb` and a wrong weekday are refused). */
function imfDate(t: string): number {
  // ECMAScript requires Date.parse to read toUTCString's output, which is IMF-fixdate: the round trip is portable.
  const ms = IMF_FIXDATE.test(t) ? Date.parse(t) : NaN;
  return Number.isNaN(ms) || new Date(ms).toUTCString() !== t ? NaN : ms;
}

/** Largest `retryAfter` reported, in seconds (1 hour); the SDK itself never waits on it. */
const MAX_RETRY_AFTER_SECONDS = 3600;

/**
 * The one value of a header sent more than once with the same value (fetch joins the values with `, `), else the text
 * as it is. Delay-seconds hold no comma and an IMF-fixdate holds one, so the parts are read one or two at a time (two
 * at a time, an odd count leaves a lone last part, which cannot equal a two-part date).
 */
function repeatedValue(text: string): string {
  const parts = text.split(",");
  for (const size of [1, 2]) {
    const values: string[] = [];
    for (let i = 0; i < parts.length; i += size)
      values.push(
        parts
          .slice(i, i + size)
          .join(",")
          .trim(),
      );
    const [first] = values;
    if (first !== undefined && values.every((value) => value === first)) return first;
  }
  return text;
}

/**
 * `Retry-After`: delay-seconds or an IMF-fixdate (the obsolete RFC 850 / asctime forms count as unreadable), capped
 * at {@link MAX_RETRY_AFTER_SECONDS}; a finite integer, or undefined. A header sent more than once is read when every
 * value is the same (`120, 120`), else it is unreadable. Read when present (the LPG API documentation does not say it
 * is sent).
 * @internal
 */
export function parseRetryAfter(v: string | undefined, now: number = Date.now()): number | undefined {
  if (v === undefined) return undefined;
  const t = repeatedValue(v.trim());
  let s: number;
  if (/^\d+$/.test(t)) {
    s = Number(t);
  } else {
    const ms = imfDate(t);
    if (Number.isNaN(ms)) return undefined;
    s = Math.max(0, Math.ceil((ms - now) / 1000));
  }
  return Math.min(s, MAX_RETRY_AFTER_SECONDS);
}

/**
 * A response's `Retry-After` in seconds, an HTTP date measured against the response's own `Date` header when that is
 * a readable IMF-fixdate (so a skewed client clock does not change the wait; a repeated `Date` is read as
 * `Retry-After` is), else against `now`.
 * @internal
 */
export function retryAfterOf(headers: Readonly<Record<string, string>>, now: number = Date.now()): number | undefined {
  const served = headers["date"] === undefined ? NaN : imfDate(repeatedValue(headers["date"].trim()));
  return parseRetryAfter(headers["retry-after"], Number.isNaN(served) ? now : served);
}
