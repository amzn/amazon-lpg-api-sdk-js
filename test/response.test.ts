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
/** The HTTP response an SDK error keeps and its Retry-After (src/http/response.ts). */
import { inspect } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { httpResponse, parseRetryAfter, retryAfterOf } from "../src/http/response.js";

describe("httpResponse", () => {
  it("is frozen, lower-cases header names, stringifies values and hides the headers and the body", () => {
    // A JS caller may pass a non-string header value.
    const headers = { "Content-Type": "application/json", "X-Count": 3 } as unknown as Record<string, string>;
    const r = httpResponse(400, "Bad Request", headers, "secret body");
    expect(Object.isFrozen(r) && Object.isFrozen(r.headers)).toBe(true);
    expect(r.headers).toEqual({ "content-type": "application/json", "x-count": "3" });
    expect([r.status, r.statusText, r.body]).toEqual([400, "Bad Request", "secret body"]);
    expect(Object.keys(r)).toEqual(["status", "statusText"]);
    expect(JSON.stringify(r)).not.toContain("secret");
    expect(JSON.stringify(r)).not.toContain("content-type");
  });

  it("util.inspect (as console.log uses) does not print the headers or the body", () => {
    const r = httpResponse(403, "Forbidden", { "x-proxy-secret": "p-secret" }, "secret body");
    expect(inspect(r, { depth: Infinity })).not.toContain("secret");
  });

  it("refuses a status that is not a three-digit integer (TypeError); 600-999 are kept, as a server may send them", () => {
    for (const status of ["503", undefined, null, NaN, Infinity, 0, 99, 1000, 503.5, 503n, { valueOf: () => 503 }]) {
      expect(() => httpResponse(status as unknown as number, "", {}, ""), String(status)).toThrow(TypeError);
    }
    expect(() => httpResponse("503" as unknown as number, "", {}, "")).toThrow(
      new TypeError("An HTTP status must be an integer from 100 to 999 (got string)"),
    );
    expect(() => httpResponse(1000, "", {}, "")).toThrow(
      new TypeError("An HTTP status must be an integer from 100 to 999 (got 1000)"),
    );
    expect([100, 599, 600, 999].map((s) => httpResponse(s, "", {}, "").status)).toEqual([100, 599, 600, 999]);
  });

  it("keeps a __proto__ header as an own member and accepts no headers", () => {
    const h = httpResponse(200, "", JSON.parse('{"__proto__":"p"}') as Record<string, string>, "").headers;
    expect(Object.getOwnPropertyDescriptor(h, "__proto__")?.value).toBe("p");
    expect(Object.getPrototypeOf(h)).toBe(Object.prototype);
    expect(httpResponse(204, "", undefined, "").headers).toEqual({});
    expect(httpResponse(200, "", { "X-A": "1", "x-a": "2" }, "").headers).toEqual({ "x-a": "2" }); // last one wins, no TypeError
  });
});

describe("parseRetryAfter (delay-seconds or IMF-fixdate, at most 3600)", () => {
  const now = Date.parse("Wed, 21 Oct 2015 07:28:00 GMT");
  it.each<[string | undefined, number | undefined]>([
    [undefined, undefined],
    ["0", 0],
    ["120", 120],
    [" 7 ", 7],
    ["3600", 3600],
    ["3601", 3600],
    ["99999999999999999999", 3600],
    ["Wed, 21 Oct 2015 07:28:30 GMT", 30],
    ["Wed, 21 Oct 2015 07:28:00 GMT", 0],
    ["Tue, 20 Oct 2015 07:28:00 GMT", 0],
    ["Thu, 22 Oct 2015 07:28:00 GMT", 3600],
    ["", undefined],
    ["-1", undefined],
    ["1.5", undefined],
    ["1e3", undefined],
    ["+5", undefined],
    ["Thu, 21 Oct 2015 07:28:30 GMT", undefined], // wrong weekday
    ["Sat, 31 Feb 2015 07:28:30 GMT", undefined], // no such day
    ["Wednesday, 21-Oct-15 07:28:30 GMT", undefined], // RFC 850
    ["Wed Oct 21 07:28:30 2015", undefined], // asctime
    ["Wed, 21 Oct 2015 07:28:30 UTC", undefined],
    ["wed, 21 oct 2015 07:28:30 GMT", undefined],
    // A repeated header, as fetch joins it: read when every value is the same.
    ["120, 120", 120],
    ["120,120", 120],
    ["7, 7, 7", 7],
    ["Wed, 21 Oct 2015 07:28:30 GMT, Wed, 21 Oct 2015 07:28:30 GMT", 30],
    ["120, 60", undefined],
    ["120, ", undefined],
    ["Wed, 21 Oct 2015 07:28:30 GMT, 30", undefined],
  ])("%j -> %j", (v, s) => {
    expect(parseRetryAfter(v, now)).toBe(s);
  });

  it("rounds a fractional wait up and defaults now to the clock", () => {
    expect(parseRetryAfter("Wed, 21 Oct 2015 07:28:01 GMT", now - 1)).toBe(2);
    vi.useFakeTimers({ now });
    try {
      expect(parseRetryAfter("Wed, 21 Oct 2015 07:29:00 GMT")).toBe(60);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("retryAfterOf (a response's Retry-After, against its own Date)", () => {
  const now = Date.parse("Wed, 21 Oct 2015 07:28:00 GMT");
  it("an HTTP date counts from the response's Date when readable, else from now", () => {
    const at = "Wed, 21 Oct 2015 07:28:30 GMT";
    expect(retryAfterOf({ "retry-after": at, date: "Wed, 21 Oct 2015 07:28:00 GMT" }, now + 600_000)).toBe(30); // a fast client clock
    expect(retryAfterOf({ "retry-after": at, date: "not a date" }, now)).toBe(30);
    expect(retryAfterOf({ "retry-after": at }, now - 60_000)).toBe(90);
    expect(retryAfterOf({ "retry-after": "7", date: "Wed, 21 Oct 2015 07:28:00 GMT" }, now)).toBe(7);
    expect(retryAfterOf({}, now)).toBeUndefined();
    // A repeated Date, as fetch joins it, is read as a repeated Retry-After is; differing dates are not read.
    expect(
      retryAfterOf(
        { "retry-after": at, date: "Wed, 21 Oct 2015 07:28:00 GMT, Wed, 21 Oct 2015 07:28:00 GMT" },
        now + 600_000,
      ),
    ).toBe(30);
    expect(
      retryAfterOf(
        { "retry-after": at, date: "Wed, 21 Oct 2015 07:28:00 GMT, Wed, 21 Oct 2015 07:27:00 GMT" },
        now - 60_000,
      ),
    ).toBe(90);
  });
});
