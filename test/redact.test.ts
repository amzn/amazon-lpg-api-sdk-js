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
 * Credential redaction (src/errors/redact.ts): what API Gateway, AWS STS or a proxy quotes back in an error text, in
 * raw, JSON-escaped, quoted, JSON-array and query forms, in linear time.
 */
import { describe, expect, it } from "vitest";
import { redactCredentials } from "../src/errors/redact.js";

describe("redactCredentials", () => {
  it.each<[string, string]>([
    ["x-api-key:KEY1 next", "x-api-key:[REDACTED] next"],
    ["X-Api-Key : abc def\nnext", "X-Api-Key : [REDACTED] def\nnext"],
    ["x-api-key=KEY1 next", "x-api-key=[REDACTED] next"],
    ['{"m":"x-amz-security-token:FwoG\\/Zz+AbC\\/DeF==\\nnext"}', '{"m":"x-amz-security-token:[REDACTED]\\nnext"}'],
    ["x\\u002damz\\u002dsecurity\\u002dtoken:SECRET\\u002fMORE", "x\\u002damz\\u002dsecurity\\u002dtoken:[REDACTED]"],
    [
      "x\\u002dapi\\u002dkey:K,x-amz-security-token\\u003aT",
      "x\\u002dapi\\u002dkey:[REDACTED],x-amz-security-token\\u003a[REDACTED]",
    ],
    [
      "?X-Amz-Security-Token=tok%2F1&X-Amz-Credential=AKID%2F2026&X-Amz-Signature=deadbeef&x=1",
      "?X-Amz-Security-Token=[REDACTED]&X-Amz-Credential=[REDACTED]&X-Amz-Signature=[REDACTED]&x=1",
    ],
    [
      "?X-Amz-Security-Token=tok&X-Amz-Date=20261121&x-api-key=k1&b",
      "?X-Amz-Security-Token=[REDACTED]&X-Amz-Date=20261121&x-api-key=[REDACTED]",
    ],
    [
      "Authorization: AWS4-HMAC-SHA256 Credential=AKID/20260904/us-east-1/execute-api/aws4_request, SignedHeaders=host;x-amz-date, Signature=ab12",
      "Authorization: AWS4-HMAC-SHA256 Credential=[REDACTED], SignedHeaders=host;x-amz-date, Signature=[REDACTED]",
    ],
    [
      '{"h":"Credential=AKID\\/2026\\u002fus\\u002Fx, Signature=ab\\u00zz"}',
      '{"h":"Credential=[REDACTED], Signature=[REDACTED]\\u00zz"}',
    ],
    ["x-api-key:KEY,x-amz-security-token: TOKEN", "x-api-key:[REDACTED],x-amz-security-token: [REDACTED]"],
    [
      "x-api-key=K1&x-api-key: K2&X-API-KEY\\u003aK3",
      "x-api-key=[REDACTED]&x-api-key: [REDACTED]&X-API-KEY\\u003a[REDACTED]",
    ],
    ["x-api-key:K1x-amz-security-token:T2 tail", "x-api-key:[REDACTED] tail"],
    [
      "x-api-key:K1&x-amz-security-token:T2&tail,more next",
      "x-api-key:[REDACTED]&x-amz-security-token:[REDACTED] next",
    ],
    ["Signature=x-api-key:K1,K2 next", "Signature=[REDACTED] next"],
    ["x-api-key:KEY&tail,more next", "x-api-key:[REDACTED] next"],
    ["x-amz-security-token:T 'quoted' \"q\"", "x-amz-security-token:[REDACTED] 'quoted' \"q\""],
    ['{"x-api-key":"K1","b":1}', '{"x-api-key":"[REDACTED]","b":1}'],
    ['{"m":"{\\"x-amz-security-token\\": \\"T1\\"}"}', '{"m":"{\\"x-amz-security-token\\": \\"[REDACTED]\\"}"}'],
    ['x-api-key: "K1" next', 'x-api-key: "[REDACTED]" next'],
    [
      "X-Amz-Security-Token\\u003dTOK&X-Amz-Signature\\u003dSIG&x\\u003d1",
      "X-Amz-Security-Token\\u003d[REDACTED]&X-Amz-Signature\\u003d[REDACTED]&x\\u003d1",
    ],
    // Only an `&` before an X-Amz- query parameter or a credential name ends a value: an API key may hold `&b=`.
    ["x-api-key\\u003dK&b\\u003d1", "x-api-key\\u003d[REDACTED]"],
    ["Credential\\u003dAKID/2026, Signature\\u003dab12", "Credential\\u003d[REDACTED], Signature\\u003d[REDACTED]"],
    ["no credentials here: x-api-key without separator", "no credentials here: x-api-key without separator"],
    // A shorter value inside a longer one of the other kind ends where the outer one ends.
    ["x-api-key:aSignature=b,c next", "x-api-key:[REDACTED] next"],
    ["x-api-key:K1Credential=AKID&rest next", "x-api-key:[REDACTED] next"],
    // The next credential name ends a header value: after blanks, and in its X-Amz- form.
    ["x-api-key:K,X-Amz-Signature=S,x", "x-api-key:[REDACTED],X-Amz-Signature=[REDACTED],x"],
    ["x-api-key:K, x-amz-security-token:T", "x-api-key:[REDACTED], x-amz-security-token:[REDACTED]"],
    // Single-quoted values.
    ["x-api-key: 'K1' next", "x-api-key: '[REDACTED]' next"],
    ["x-api-key='K1'&b", "x-api-key='[REDACTED]'&b"],
    // A writer that also escapes & hides the rest of the escaped query (more is hidden, nothing leaks).
    ["X-Amz-Security-Token\\u003dTOK\\u0026X-Amz-Date\\u003d2026 tail", "X-Amz-Security-Token\\u003d[REDACTED] tail"],
    // JSON arrays and comma-joined quoted values: every value is redacted, and a following JSON key is kept.
    ['{"x-api-key":["SECRET"]}', '{"x-api-key":["[REDACTED]"]}'],
    ['{"x-api-key":["K1","K2"],"b":1}', '{"x-api-key":["[REDACTED]"],"b":1}'],
    ['{"x-amz-security-token": [ "T1" , "T2" ] }', '{"x-amz-security-token": [ "[REDACTED]" ] }'],
    ['{"x-api-key": [\n  "K1",\n  "K2"\n]}', '{"x-api-key": [\n  "[REDACTED]"\n]}'],
    ['{"x-api-key":[["K1"]]}', '{"x-api-key":[["[REDACTED]"]]}'],
    ['{"x-api-key":[["K1"],["K2"]],"b":1}', '{"x-api-key":[["[REDACTED]"]],"b":1}'],
    ['{"x-api-key":["K1", ["K2"]]}', '{"x-api-key":["[REDACTED]"]]}'],
    [
      JSON.stringify({ "x-api-key": [["K1"], ["K2"]] }, null, 2),
      JSON.stringify({ "x-api-key": [["[REDACTED]"]] }, null, 2),
    ],
    ['{\\"x-api-key\\":[\\"K1\\",\\"K2\\"]}', '{\\"x-api-key\\":[\\"[REDACTED]\\"]}'],
    ["x-api-key: 'K1', 'K2' next", "x-api-key: '[REDACTED]' next"],
    [
      '{"x-api-key":"K1","x-amz-security-token":"T1"}',
      '{"x-api-key":"[REDACTED]","x-amz-security-token":"[REDACTED]"}',
    ],
    // Comma-joined values after a blank (as HTTP joins a repeated header), a quoted value with blanks, a line break
    // before the value.
    ["x-api-key: K1, K2 next", "x-api-key: [REDACTED] next"],
    ['x-api-key: "K 1" next', 'x-api-key: "[REDACTED]" next'],
    // An API key may hold any visible ASCII character: a quote that does not close the value, a backslash, `&z=`.
    ["x-api-key:abc'SECRETKEY1234567890ab", "x-api-key:[REDACTED]"],
    ["x-api-key:abc\\SECRETKEY1234567890ab", "x-api-key:[REDACTED]"],
    ["x-api-key=abc&z=SECRETKEY1234567890ab", "x-api-key=[REDACTED]"],
    [JSON.stringify({ "x-api-key": "abc'SECRET\"K\\L" }), '{"x-api-key":"[REDACTED]"}'],
    [JSON.stringify({ "x-api-key": "abc\\nSECRET" }), '{"x-api-key":"[REDACTED]"}'],
    ["x-api-key:K'. next", "x-api-key:[REDACTED] next"],
    ["?x-amz-security-token=T&X-Amz-Date=2026&b", "?x-amz-security-token=[REDACTED]&X-Amz-Date=2026&b"],
    // `=>` as the separator (Ruby and Perl hash dumps), raw or JSON-escaped; a line break before the value.
    ["'x-api-key' => 'SECRETKEY1234567890ab'", "'x-api-key' => '[REDACTED]'"],
    ['"x-api-key"\\u003d\\u003e"K1" next', '"x-api-key"\\u003d\\u003e"[REDACTED]" next'],
    ['{"Authorization" => "Basic dXNlcjpwdw=="}', '{"Authorization" => [REDACTED]'],
    // After a `=>` value, the next `"key" =>` is kept; a SigV4 Authorization keeps SignedHeaders.
    ['{"x-api-key"=>"K", "a"=>"1", "requestId"=>"r-1"}', '{"x-api-key"=>"[REDACTED]", "a"=>"1", "requestId"=>"r-1"}'],
    ['{"x-api-key" => "K", "requestId" => "r-1"}', '{"x-api-key" => "[REDACTED]", "requestId" => "r-1"}'],
    [
      '{"Authorization" => "AWS4-HMAC-SHA256 Credential=AKID/x, SignedHeaders=host, Signature=ab"}',
      '{"Authorization" => "AWS4-HMAC-SHA256 Credential=[REDACTED], SignedHeaders=host, Signature=[REDACTED]"}',
    ],
    // A `=>` list of values, a `=>` Authorization array, and a multi-line Perl Data::Dumper hash: the next key is kept.
    ['{"x-api-key"=>["K1", "K2"], "a"=>1}', '{"x-api-key"=>["[REDACTED]"], "a"=>1}'],
    ['{"Authorization"=>["Basic x"], "a"=>"1"}', '{"Authorization"=>[[REDACTED]], "a"=>"1"}'],
    [
      "$VAR1 = {\n  'x-api-key' => 'K1',\n  'a' => '1'\n};",
      "$VAR1 = {\n  'x-api-key' => '[REDACTED]',\n  'a' => '1'\n};",
    ],
    // `\N`, `\R` and `\T` are not JSON escapes: the value goes on. The limits: a key holding `\n`, `\r` or `\t` as text,
    // or a quote before `,`, shows the rest of the key (it cannot be told from the end of the value).
    ["x-api-key:ab\\TSECRET next", "x-api-key:[REDACTED] next"],
    ["x-api-key: SEC\\R\\NRET1 next", "x-api-key: [REDACTED] next"],
    ['{"x-api-key":"ab\\NSE CRET"}', '{"x-api-key":"[REDACTED]"}'],
    ["X-Amz-Security-Token=ab\\NSECRET&X-Amz-Date=1", "X-Amz-Security-Token=[REDACTED]&X-Amz-Date=1"],
    ["x-api-key:ab\\nSECRET", "x-api-key:[REDACTED]\\nSECRET"],
    ['{"x-api-key":"ab\',SECRET"}', '{"x-api-key":"[REDACTED]\',SECRET"}'],
    ["x-api-key:\nSECRETKEY1234567890ab", "x-api-key:\n[REDACTED]"],
    ['"x-api-key":\n  "K1"', '"x-api-key":\n  "[REDACTED]"'],
    ['{"x-api-key":\\n  \\"K1\\"}', '{"x-api-key":\\n  \\"[REDACTED]\\"}'],
    // Authorization and Proxy-Authorization (any value but a well-formed SigV4 one): the rest of the line, quotes
    // included, or a JSON array to its closing bracket.
    [
      "CONNECT h:443 HTTP/1.1\r\nproxy-authorization: Basic dXNlcjpwdw==\r\nhost: h",
      "CONNECT h:443 HTTP/1.1\r\nproxy-authorization: [REDACTED]\r\nhost: h",
    ],
    [
      "CONNECT h:443 HTTP/1.1 | proxy-authorization: Basic dXNlcjpwdw== | host: h",
      "CONNECT h:443 HTTP/1.1 | proxy-authorization: [REDACTED]",
    ],
    ["Authorization: Bearer tok\nnext", "Authorization: [REDACTED]\nnext"],
    [
      'Proxy-Authorization: Digest username="u", nonce="n", response="r1"\nnext',
      "Proxy-Authorization: [REDACTED]\nnext",
    ],
    [
      '{"m":"Proxy-Authorization: Digest username=\\"u\\", response=\\"r1\\"\\nnext"}',
      '{"m":"Proxy-Authorization: [REDACTED]\\nnext"}',
    ],
    ['{"authorization":"Basic dXNlcjpwdw==","b":1}', '{"authorization":[REDACTED]'],
    ['{"Authorization":["Bearer t1","Bearer t2"]}', '{"Authorization":[[REDACTED]]}'],
    ['{"Authorization": [\n  "Bearer t1",\n  "Bearer t2"\n],\n"b": 1}', '{"Authorization": [[REDACTED]],\n"b": 1}'],
    ["Authorization:\n  Bearer tok", "Authorization:\n  [REDACTED]"],
    ['{"authorization":\\n  \\"Bearer tok\\"}', '{"authorization":\\n  [REDACTED]'],
    [JSON.stringify({ Authorization: 'Digest username="CORP\\nancy", response="r1"' }), '{"Authorization":[REDACTED]'],
    [
      "Authorization: AWS4-HMAC-SHA256 Credential=AKID/x, SignedHeaders=host, Signature=ab Basic tok",
      "Authorization: [REDACTED]",
    ],
    // SigV4 is left alone only when the signature ends the value (two headers joined with ", " are redacted whole).
    [
      "Authorization: AWS4-HMAC-SHA256 Credential=AKID/x, SignedHeaders=host, Signature=ab, Bearer tok",
      "Authorization: [REDACTED]",
    ],
    [
      "Authorization: AWS4-HMAC-SHA256 Credential=AKID\\tok, SignedHeaders=host, Signature=ab",
      "Authorization: [REDACTED]",
    ],
    [
      '{"authorization":"AWS4-HMAC-SHA256 Credential=AKID\\/x, SignedHeaders=host, Signature=ab","b":1}',
      '{"authorization":"AWS4-HMAC-SHA256 Credential=[REDACTED], SignedHeaders=host, Signature=[REDACTED]","b":1}',
    ],
    [
      "{Authorization=AWS4-HMAC-SHA256 Credential=AKID/x, SignedHeaders=host, Signature=ab, X-Amz-Date=20260904}",
      "{Authorization=AWS4-HMAC-SHA256 Credential=[REDACTED], SignedHeaders=host, Signature=[REDACTED], X-Amz-Date=20260904}",
    ],
    // An Authorization array ends at the ] that closes it, not at one inside a value or between nested arrays.
    [
      '{"Proxy-Authorization":["Digest uri=\\"[::1]:443\\", response=\\"r1\\""],"b":1}',
      '{"Proxy-Authorization":[[REDACTED]],"b":1}',
    ],
    ['{"Authorization":[["Bearer t1"],["Bearer t2"]]}', '{"Authorization":[[REDACTED]]}'],
    ["Authorization: [Bearer t1] Bearer t2", "Authorization: [[REDACTED]"],
    ["Authorization: Basic tok\\\nnext", "Authorization: [REDACTED]\\\nnext"],
    ["Authorization: AWS4-HMAC-SHA256 tok", "Authorization: [REDACTED]"],
    ["Authorization: AWS4-HMAC-SHA256X Credential=AKID", "Authorization: [REDACTED]"],
    ['{"m":"Proxy-Authorization: Basic dXNlcjpwdw==\\nnext"}', '{"m":"Proxy-Authorization: [REDACTED]\\nnext"}'],
    [
      "Authorization:  AWS4-HMAC-SHA256 Credential=AKID/x, SignedHeaders=host, Signature=ab",
      "Authorization:  AWS4-HMAC-SHA256 Credential=[REDACTED], SignedHeaders=host, Signature=[REDACTED]",
    ],
    ["Authorization header requires 'Credential' parameter.", "Authorization header requires 'Credential' parameter."],
    ["", ""],
  ])("%j", (text, expected) => {
    expect(redactCredentials(text)).toBe(expected);
  });

  it("returns the same string when there is nothing to redact", () => {
    const s = "403 Forbidden: no credential material";
    expect(redactCredentials(s)).toBe(s);
  });

  // Linear: these four ~1 MB inputs take about 0.25 s together; the quadratic variant (each name re-measuring its
  // value) takes minutes, so the 10 s bound only catches that, not machine load.
  it("redacts a long value whole and stays linear on hostile input", () => {
    expect(redactCredentials(`x-api-key:${"a,".repeat(2000)}end`)).toBe("x-api-key:[REDACTED]");
    const t = performance.now();
    expect(redactCredentials("x-api-key:".repeat(100_000))).toBe("x-api-key:[REDACTED]");
    expect(redactCredentials("Signature=a,".repeat(100_000))).toBe("Signature=[REDACTED],".repeat(100_000));
    expect(redactCredentials('"x-api-key":"'.repeat(100_000))).toBe('"x-api-key":"[REDACTED]'.repeat(100_000));
    expect(redactCredentials("x-api-key\\u003d".repeat(100_000))).toBe("x-api-key\\u003d[REDACTED]");
    expect(redactCredentials('"x-api-key":["K",'.repeat(100_000))).toBe('"x-api-key":["[REDACTED]",'.repeat(100_000));
    expect(redactCredentials("authorization:".repeat(100_000))).toBe("authorization:[REDACTED]");
    expect(redactCredentials(`x-api-key:a,${" ".repeat(200_000)}x-api-key:b`)).toBe(
      `x-api-key:[REDACTED],${" ".repeat(200_000)}x-api-key:[REDACTED]`,
    );
    expect(performance.now() - t, "the quadratic variant takes minutes").toBeLessThan(10_000);
  });
});

// An error message can be built from text that is redacted already (an STS error's text, redacted, then quoted in an
// error whose constructor redacts its message): a second pass must give the same text.
describe("redactCredentials is idempotent", () => {
  it.each([
    ["x-api-key: K123", "x-api-key: [REDACTED]"],
    ["proxy-authorization: Basic dXNl | x", "proxy-authorization: [REDACTED]"],
    ["Authorization=AWS4 Credential=AKID/x, Signature=ab", "Authorization=[REDACTED]"],
    ["Authorization=[abc]", "Authorization=[[REDACTED]]"],
    ['{"x-api-key":"K","b":1}', '{"x-api-key":"[REDACTED]","b":1}'],
    ["x-api-key: [REDACTED] (see the request log)", "x-api-key: [REDACTED] (see the request log)"],
    ["X-Amz-Security-Token=[REDACTED]\\", "X-Amz-Security-Token=[REDACTED]\\"],
  ])("%j -> %j, and the same again", (input, once) => {
    expect(redactCredentials(input)).toBe(once);
    expect(redactCredentials(redactCredentials(input))).toBe(once);
  });

  // A value that only starts with `[REDACTED]` is a credential: it is redacted from the value's start, which is the
  // `[` here (the text before it stays), so the output reads `[[REDACTED]`.
  it.each([
    ["x-api-key: [REDACTED]SECRET", "x-api-key: [[REDACTED]"],
    ["x-api-key: [REDACTED]!SECRET", "x-api-key: [[REDACTED]"],
    ["x-api-key: [REDACTED]&b=SECRET", "x-api-key: [[REDACTED]"],
    ['{"x-api-key":"[REDACTED]$SECRET"}', '{"x-api-key":"[REDACTED]"}'],
    ['"x-api-key":["[REDACTED]","SECRET"]', '"x-api-key":["[REDACTED]"]'],
    ["'x-api-key' => '[REDACTED]', 'SECRET'", "'x-api-key' => '[REDACTED]'"],
    ["Authorization: [REDACTED] Bearer SECRET", "Authorization: [[REDACTED]"],
    ["Signature=[REDACTED]!SECRET", "Signature=[REDACTED]"],
  ])("a value that only starts with [REDACTED] is redacted: %j -> %j", (input, once) => {
    expect(redactCredentials(input)).toBe(once);
    expect(redactCredentials(once)).toBe(once);
  });

  it("stays linear on text full of [REDACTED] values", () => {
    const t = performance.now();
    for (const unit of [
      "x-api-key:[REDACTED]a",
      "x-api-key=[REDACTED]",
      "Authorization: [REDACTED]\n",
      '"authorization":["[REDACTED]",',
    ]) {
      const once = redactCredentials(unit.repeat(50_000));
      expect(redactCredentials(once), unit).toBe(once);
    }
    expect(performance.now() - t, "the quadratic variant takes minutes").toBeLessThan(10_000);
  });

  // Documented limits. An Authorization value that is `[REDACTED]` up to the end of its line is taken as redacted
  // (the first pass of `Authorization: Basic x\nNEXT` writes exactly that and leaves NEXT), so a `[` there is not read
  // as an Authorization list. A name inside another's value can extend a redaction to where the outer value would not
  // end, so a second pass hides more, never less.
  it.each([
    ["Authorization: [REDACTED]\nNEXT", "Authorization: [REDACTED]\nNEXT", "Authorization: [REDACTED]\nNEXT"],
    ["x-api-key: [REDACTED]);", "x-api-key: [REDACTED]);", "x-api-key: [REDACTED]);"],
    ["Authorization: Bearer x-api-key:\nHost: h", "Authorization: [REDACTED] h", "Authorization: [[REDACTED]"],
  ])("%j -> %j -> %j", (input, once, twice) => {
    expect(redactCredentials(input)).toBe(once);
    expect(redactCredentials(once)).toBe(twice);
  });

  it("redacting twice equals redacting once, or hides more, over 20,000 random token strings", () => {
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
      "\\n",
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
      "!",
      ";",
      "Bearer ",
    ];
    let seed = 2020; // mulberry32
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
      const once = redactCredentials(text);
      const twice = redactCredentials(once);
      if (twice === once) same++;
      else expect(secrets(twice), JSON.stringify(text)).toBeLessThanOrEqual(secrets(once));
    }
    expect(same).toBeGreaterThan(19_900);
  });
});
