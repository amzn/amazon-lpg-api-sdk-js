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
 * The STS path redacts a text, escapes it with printable (`\r\n` -> `\u000d\u000a`), and the LPGCredentialsError
 * constructor redacts it again. The second pass must not read `[REDACTED]\u000aHost: sts` as a value that goes on after
 * `[REDACTED]` and redact it again (`[[REDACTED]`, the next line hidden), or credentials.test.ts's "redacts
 * Authorization and Proxy-Authorization values to the end of the line" fails. After `[REDACTED]`, an escaped line break
 * ends a value where a raw one does; anything a credential holds after `[REDACTED]` is still redacted.
 */
import { describe, expect, it } from "vitest";
import { redactCredentials as r } from "../src/errors/redact.js";
import { printable } from "../src/util/printable.js";

describe("an escaped line break after [REDACTED] ends the value, as a raw one does", () => {
  it("the STS path (redact, printable, redact) keeps the next line", () => {
    const t =
      "HTTP/1.1 403 Forbidden CONNECT sts.amazonaws.com:443 HTTP/1.1\r\nProxy-Authorization: Basic dXNlcjpTM2NyZXRQcm94eVB3\r\nHost: sts";
    const once = printable(r(t));
    expect(once).not.toContain("dXNlcjpTM2NyZXRQcm94eVB3");
    expect(once).toContain("Host: sts");
    expect(r(once)).toBe(once);
  });

  it.each([
    "HTTP/1.1\\u000d\\u000aProxy-Authorization: [REDACTED]\\u000aHost: sts",
    "Proxy-Authorization: [REDACTED]\\u000dHost: sts",
    "Authorization: [REDACTED]\\u000ANEXT",
    "x-api-key: [REDACTED]\\u000aNEXT",
    "x-api-key: [REDACTED]);\\u000aNEXT",
    "X-Amz-Security-Token=[REDACTED]\\u000a,NEXT;",
    '"authorization":[REDACTED]\\u000anext',
  ])("keeps %j (as with a raw line break)", (t) => {
    expect(r(t)).toBe(t);
    expect(r(t.replace(/\\u000[adAD]/g, "\n"))).toBe(t.replace(/\\u000[adAD]/g, "\n"));
  });

  it.each([
    ["x-api-key: [REDACTED]!SECRET", "x-api-key: [[REDACTED]"],
    ["x-api-key: [REDACTED]!\\u000aSECRET", "x-api-key: [[REDACTED]"],
    ["x-api-key: [REDACTED]\\u000bSECRET", "x-api-key: [[REDACTED]"],
    ["x-api-key: [REDACTED]\\uSECRET", "x-api-key: [[REDACTED]"],
    // An escaped backslash before `u000a` is not a line break.
    ["x-api-key: [REDACTED]\\\\u000aSECRET", "x-api-key: [[REDACTED]"],
    // An Authorization list runs on over lines; `\t` before the line break is a value character.
    ["Authorization\t=>[REDACTED]\t\\u000ASECRET}=>", "Authorization\t=>[[REDACTED]"],
    ["x-api-key: K\\u000aSECRET", "x-api-key: [REDACTED]"],
  ])("still redacts %j", (t, want) => {
    expect(r(t)).toBe(want);
  });

  it("redact, printable, redact never shows more than redact, printable, over 20,000 random token strings", () => {
    const tokens = [
      "x-api-key",
      "X-Amz-Security-Token",
      "Authorization",
      "proxy-authorization",
      "Credential",
      "Signature",
      ":",
      "=",
      "=>",
      " ",
      "\n",
      "\r\n",
      "\\n",
      "\\u000a",
      '"',
      "'",
      "[",
      "]",
      ",",
      "&",
      "{",
      "}",
      "SECRET",
      "AWS4-HMAC-SHA256 ",
      "[REDACTED]",
      "\\",
      ")",
      ";",
      "Bearer ",
      "\t",
    ];
    let seed = 20301205; // mulberry32
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const secrets = (text: string) => text.split("SECRET").length - 1;
    let same = 0;
    for (let i = 0; i < 20_000; i++) {
      let text = "";
      for (let n = 1 + Math.floor(random() * 12); n > 0; n--) text += tokens[Math.floor(random() * tokens.length)];
      const once = printable(r(text));
      const twice = r(once);
      if (twice === once) same++;
      else expect(secrets(twice), JSON.stringify(text)).toBeLessThanOrEqual(secrets(once));
    }
    expect(same).toBeGreaterThan(19_700);
  });
});
