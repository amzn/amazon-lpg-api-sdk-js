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
 * The SigV4 signer (src/aws/signer.ts). Every row of test/vectors/signer.json is a literal (or recorded) value from
 * the Java SDK's own signer tests: its golden request shapes, the AWS SigV4 test suite, and computed rows; one golden
 * row (G1.5) was recorded from the Java signer itself. The rows whose path has a `.` or `..` segment are signed as
 * written, as Java signs them; fetch would send another path, so the SDK's request path refuses them before sending
 * (assertSendablePath).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SignatureV4 } from "@smithy/signature-v4";
import { describe, expect, it } from "vitest";
import { NodeSha256 } from "../src/aws/sha256.js";
import { assertSendablePath, rawPath, signRequest, type SignInput } from "../src/aws/signer.js";

interface Vector {
  id: string;
  set: string;
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | null;
  accessKey: string;
  secret: string;
  sessionToken: string | null;
  region: string;
  service: string;
  date: string;
  expectedSignedHeaders: string;
  expectedSignature: string;
  expectedAuthorization?: string;
}
const V = (JSON.parse(readFileSync(join(import.meta.dirname, "vectors/signer.json"), "utf8")) as { vectors: Vector[] })
  .vectors;

const input = (v: Vector): SignInput => ({
  method: v.method,
  url: v.url,
  headers: v.headers,
  ...(v.body === null ? {} : { body: v.body }),
  credentials: {
    accessKeyId: v.accessKey,
    secretAccessKey: v.secret,
    ...(v.sessionToken === null ? {} : { sessionToken: v.sessionToken }),
  },
  region: v.region,
  service: v.service,
  signingDate: new Date(v.date),
});
const part = (auth: string, name: string) => new RegExp(`${name}=([^,]+)`).exec(auth)?.[1];
const LPG = V.find((v) => v.id === "G1.3 PUT with body")!;
const VANILLA = V.find((v) => v.id === "get-vanilla")!;
/** VANILLA's Authorization from SignatureV4 itself, configured as signRequest configures it, with this exact method. */
async function signedDirectly(method: string): Promise<string | undefined> {
  const v = VANILLA;
  const signed = await new SignatureV4({
    service: v.service,
    region: v.region,
    credentials: { accessKeyId: v.accessKey, secretAccessKey: v.secret },
    sha256: NodeSha256,
    uriEscapePath: false,
    applyChecksum: false,
  }).sign(
    {
      method,
      protocol: "https:",
      hostname: "example.amazonaws.com",
      path: "/",
      query: {},
      headers: { ...v.headers },
      body: "",
    },
    { signingDate: new Date(v.date) },
  );
  return signed.headers.authorization;
}
/** The rows with a dot segment in the path: signed as written, as Java; fetch would send another path. */
const DOT_SEGMENT_ROWS = new Set([
  "get-relative-unnormalized",
  "get-relative-relative-unnormalized",
  "get-slash-dot-slash-unnormalized",
  "get-slash-pointless-dot-unnormalized",
  "dot-segments-unnormalised",
]);

describe("Java signer vectors", () => {
  it.each(V.map((v) => [`${v.set}: ${v.id}`, v] as const))("%s", async (_, v) => {
    const h = await signRequest(input(v));
    expect(part(h.authorization!, "SignedHeaders")).toBe(v.expectedSignedHeaders);
    expect(part(h.authorization!, "Signature")).toBe(v.expectedSignature);
    if (v.expectedAuthorization) expect(h.authorization).toBe(v.expectedAuthorization);
    expect(h["x-amz-security-token"]).toBe(v.sessionToken ?? undefined);
  });

  it("covers the SDK's own shapes, the AWS suite and the computed rules", () => {
    expect(V.filter((v) => v.set === "golden")).toHaveLength(5);
    expect(V.filter((v) => v.set === "suite")).toHaveLength(17);
    expect(V.filter((v) => v.set === "computed")).toHaveLength(9);
    expect(V.filter((v) => v.set === "standard")).toHaveLength(2);
    expect(V).toHaveLength(33);
    expect(V.filter((v) => v.set === "computed").map((v) => v.id)).toContain("unsigned-headers-ignored");
    // Every other row signs exactly the path fetch sends.
    for (const v of V.filter((x) => !DOT_SEGMENT_ROWS.has(x.id)))
      expect(rawPath(v.url), v.id).toBe(new URL(v.url).pathname);
    // The golden and suite rows pin the whole Authorization header, not only the signature.
    for (const v of V.filter((x) => x.set !== "computed"))
      expect(v.expectedAuthorization, v.id).toMatch(/^AWS4-HMAC-SHA256 Credential=/);
  });
});

describe("signRequest", () => {
  it("returns every header to send (lower-case names) and leaves the input alone", async () => {
    const i = { ...input(LPG), headers: { ...LPG.headers, "User-Agent": "lpg-js" } };
    const before = structuredClone({ headers: i.headers, credentials: i.credentials });
    const h = await signRequest(i);
    expect({ headers: i.headers, credentials: i.credentials }).toEqual(before);
    expect(Object.keys(h).sort()).toEqual([
      "authorization",
      "host",
      "user-agent",
      "x-amz-date",
      "x-amz-lpg-sdk-ver",
      "x-amz-security-token",
      "x-api-key",
    ]);
    expect(h["user-agent"]).toBe("lpg-js");
    expect(h["x-amz-security-token"]).toBe(LPG.sessionToken);
    expect(h).not.toHaveProperty("x-amz-content-sha256");
    expect(part(h.authorization!, "Signature")).toBe(LPG.expectedSignature);
  });

  it("signs only host, content-type (when present, as Java), x-amz-date, x-amz-security-token and x-api-key", async () => {
    const headers = { ...LPG.headers, "Content-Type": "application/json", "X-Amz-Target": "t", Accept: "*/*" };
    const h = await signRequest({ ...input(LPG), headers });
    expect(part(h.authorization!, "SignedHeaders")).toBe("content-type;host;x-amz-date;x-amz-security-token;x-api-key");
    expect([h["x-amz-target"], h.accept]).toEqual(["t", "*/*"]);
  });

  it("a caller's authorization, x-amz-date and date are replaced by the signature's own (from signingDate)", async () => {
    const stale = {
      ...LPG.headers,
      "x-amz-date": "20000101T000000Z",
      Date: "Sat, 01 Jan 2000 00:00:00 GMT",
      Authorization: "old",
    };
    const h = await signRequest({ ...input(LPG), headers: stale });
    expect(part(h.authorization!, "Signature")).toBe(LPG.expectedSignature);
    expect(h["x-amz-date"]).toBe(LPG.headers["x-amz-date"]);
    expect(h).not.toHaveProperty("date");
  });

  it("query and header keys named after Object.prototype members are ordinary keys; a __proto__ query key is refused", async () => {
    const v = VANILLA;
    await expect(signRequest({ ...input(v), url: "https://example.amazonaws.com/?__proto__=1" })).rejects.toThrow(
      new TypeError("A query key __proto__ cannot be signed"),
    );
    const q = "constructor=1&toString=3";
    const h = await signRequest({ ...input(v), url: `https://example.amazonaws.com/?${q}` });
    // The same request handed to SignatureV4 directly, with the query as plain own keys (JSON.parse keeps __proto__).
    const direct = await new SignatureV4({
      service: v.service,
      region: v.region,
      credentials: { accessKeyId: v.accessKey, secretAccessKey: v.secret },
      sha256: NodeSha256,
      uriEscapePath: false,
      applyChecksum: false,
    }).sign(
      {
        method: "GET",
        protocol: "https:",
        hostname: "example.amazonaws.com",
        path: "/",
        query: JSON.parse('{"constructor":"1","toString":"3"}'),
        headers: { ...v.headers },
        body: "",
      },
      { signingDate: new Date(v.date) },
    );
    expect(h.authorization).toBe(direct.headers.authorization);
    const protoHeader = await signRequest({
      ...input(LPG),
      headers: JSON.parse(JSON.stringify(LPG.headers).replace("{", '{"__proto__":"p",')),
    });
    expect(protoHeader.__proto__).toBe("p");
  });

  it("a caller's x-amz-content-sha256 is dropped: the body is always hashed", async () => {
    const h = await signRequest({
      ...input(LPG),
      headers: { ...LPG.headers, "X-Amz-Content-Sha256": "UNSIGNED-PAYLOAD" },
    });
    expect(part(h.authorization!, "Signature")).toBe(LPG.expectedSignature);
    expect(h).not.toHaveProperty("x-amz-content-sha256");
  });

  it("a request without host is signed without it, as Java's signer does", async () => {
    const { host: _host, ...noHost } = VANILLA.headers;
    const h = await signRequest({ ...input(VANILLA), headers: noHost });
    expect(part(h.authorization!, "SignedHeaders")).toBe("x-amz-date");
  });

  it("an STS query as URLSearchParams writes it signs as the Java vector (values are signed decoded, then re-encoded)", async () => {
    const sts = V.find((v) => v.id === "G1.4 STS AssumeRole")!;
    const u = new URL(sts.url);
    const built = `${u.origin}?${new URLSearchParams([...u.searchParams]).toString()}`;
    expect(built).toContain("RoleArn=arn%3Aaws%3Aiam%3A%3A123456789012%3Arole%2FLPGApiInvoke");
    expect((await signRequest({ ...input(sts), url: built })).authorization).toBe(sts.expectedAuthorization);
    // A space: URLSearchParams sends "+", which is signed as %20, the same as a %20 in the URL.
    const space = async (q: string) => (await signRequest({ ...input(sts), url: `${u.origin}?${q}` })).authorization;
    expect(await space("RoleSessionName=a+b")).toBe(await space("RoleSessionName=a%20b"));
  });

  it("signs every method upper-cased, as the Java SDK's signer (patch, TRACE and connect too)", async () => {
    const signed = async (method: string) => (await signRequest({ ...input(VANILLA), method })).authorization;
    expect(await signedDirectly("patch")).not.toBe(await signedDirectly("PATCH")); // the method's case is signed
    for (const method of [
      "patch",
      "Patch",
      "delete",
      "Get",
      "head",
      "options",
      "post",
      "pUt",
      "connect",
      "TRACE",
      "Track",
    ]) {
      expect(await signed(method), method).toBe(await signedDirectly(method.toUpperCase()));
    }
  });

  it("refuses a method that is not a string or not an HTTP token (TypeError)", async () => {
    for (const method of ["", "PA TCH", "GET\n", "P\u00c4TCH"]) {
      await expect(signRequest({ ...input(VANILLA), method })).rejects.toThrow(
        new TypeError(`Not an HTTP method: ${JSON.stringify(method)}`),
      );
    }
    for (const [method, got] of [
      [5, "number"],
      [undefined, "undefined"],
      [null, "null"],
      [Symbol("GET"), "symbol"],
      [new String("GET"), "object"],
    ]) {
      await expect(signRequest({ ...input(VANILLA), method: method as unknown as string })).rejects.toThrow(
        new TypeError(`The method must be a string (got ${String(got)})`),
      );
    }
  });

  it("an empty session token is no token; the method is upper-cased", async () => {
    const v = VANILLA;
    const h = await signRequest({
      ...input(v),
      method: "get",
      credentials: { accessKeyId: v.accessKey, secretAccessKey: v.secret, sessionToken: "" },
    });
    expect(h).not.toHaveProperty("x-amz-security-token");
    expect(part(h.authorization!, "Signature")).toBe(v.expectedSignature);
  });

  it("the body is hashed: a different body, a different signature", async () => {
    const a = await signRequest(input(LPG));
    const b = await signRequest({ ...input(LPG), body: `${LPG.body} ` });
    expect(part(b.authorization!, "Signature")).not.toBe(part(a.authorization!, "Signature"));
    const empty = await signRequest({ ...input(LPG), body: "" });
    const { body: _body, ...noBody } = input(LPG);
    expect(await signRequest(noBody)).toEqual(empty);
  });

  it("repeated query keys are all signed, in SigV4 order, whatever the order sent", async () => {
    const v = VANILLA;
    const sig = async (q: string) =>
      part((await signRequest({ ...input(v), url: `https://example.amazonaws.com/${q}` })).authorization!, "Signature");
    const all = await sig("?a=1&a=2&a=3");
    expect(await sig("?a=3&a=1&a=2")).toBe(all);
    for (const other of ["?a=1", "?a=1&a=2", "?a=1&a=2&a=3&a=3"]) expect(await sig(other)).not.toBe(all);
  });

  it("the host header is signed as given (the bare host name), not taken from the URL", async () => {
    const a = await signRequest(input(LPG));
    for (const host of ["lending-na-beta.amazonservices.com:443", "other.example:8443"]) {
      const b = await signRequest({ ...input(LPG), url: LPG.url.replace("lending-na-beta.amazonservices.com", host) });
      expect(b.authorization, host).toBe(a.authorization);
      expect(b.host, host).toBe("lending-na-beta.amazonservices.com");
    }
  });
});

const ACCEPTED: [string, string][] = [
  ["https://example.amazonaws.com", "/"],
  ["https://example.amazonaws.com?x=1", "/"],
  ["https://example.amazonaws.com/", "/"],
  ["https://example.amazonaws.com/v1.1/offers/o-1/redirect?x=1#frag", "/v1.1/offers/o-1/redirect"],
  ["https://h:8443/p", "/p"],
  ["https://user:pw@h/p", "/p"],
  ["https://h/a//b//", "/a//b//"],
  // Not dot segments: kept as written.
  ["https://h/a/.../b/.x/..y/x./%2e%2e%2e", "/a/.../b/.x/..y/x./%2e%2e%2e"],
  ["https://h/example space/", "/example%20space/"],
  ["https://h/a%20b%2Fc", "/a%20b%2Fc"],
  ["https://h/café", "/caf%C3%A9"],
  ["https://h/ሴ", "/%E1%88%B4"],
  ["https://h/\u{1F600}", "/%F0%9F%98%80"],
  ["https://h/a\u007fc", "/a%7Fc"],
  ["https://h/-._~!$&'()*+,;=:@", "/-._~!$&'()*+,;=:@"],
  // What WHATWG URL parsing encodes in a path, as the request is sent (and as Java's escaper writes it).
  ['https://h/a"<>`{}b', "/a%22%3C%3E%60%7B%7Db"],
  ["https://h/a^b", "/a%5Eb"],
  // Sent as written by fetch, so signed as written (Java's escaper writes %7C, %5B and %5D).
  ["https://h/a|[]b", "/a|[]b"],
];

/**
 * Characters WHATWG URL parsing (as fetch) percent-encodes in a path (the printable ones, space, DEL and a non-ASCII
 * letter), in `/a<character>b`, with the path Java's GenericUrl.getRawPath() returns for it: google-http-client
 * 1.47.1, the version the Java SDK 1.0.0 pom.xml declares (1.19.0 returns the same for these).
 */
const JAVA_RAW_PATHS: [string, string][] = [
  [" ", "/a%20b"],
  ['"', "/a%22b"],
  ["<", "/a%3Cb"],
  [">", "/a%3Eb"],
  ["^", "/a%5Eb"],
  ["`", "/a%60b"],
  ["{", "/a%7Bb"],
  ["}", "/a%7Db"],
  ["\u007f", "/a%7Fb"],
  ["\u00e9", "/a%C3%A9b"],
];

/** URLs with a `.` or `..` segment (also percent-encoded), and the index the error names. */
const DOT_SEGMENTS: [string, string, number][] = [
  ["https://h/./a", ".", 10],
  ["https://h/a/..", "..", 12],
  ["https://h/a/../b", "..", 12],
  ["https://h/a/./b?x=1", ".", 12],
  ["https://h/a/..#f", "..", 12],
  ["https://h/a/%2e%2e/b", "%2e%2e", 12],
  ["https://h/a/%2E%2E/b", "%2E%2E", 12],
  ["https://h/a/.%2e/b", ".%2e", 12],
  ["https://h/a/%2E./b", "%2E.", 12],
  ["https://h/a/%2e", "%2e", 12],
  ["https://h/a/%2E/", "%2E", 12],
  ["https://h/a/%2E", "%2E", 12],
  ["https://h/.", ".", 10],
  ["https://h//../b", "..", 11],
  ["https://h:8443/v1.1/offers/../accountlock/x", "..", 27],
];

describe("rawPath (Java GenericUrl.getRawPath)", () => {
  it.each(ACCEPTED)("%s -> %s", (url, path) => {
    expect(rawPath(url)).toBe(path);
  });

  it("every accepted path is the path WHATWG URL parsing (as fetch) sends, so the signed path is the sent one", () => {
    for (const [url, path] of ACCEPTED) expect(new URL(url).pathname, url).toBe(path);
  });

  it.each(JAVA_RAW_PATHS)(
    "%j in a path is signed as Java's getRawPath() returns it, which is the path fetch sends",
    (character, path) => {
      const url = `https://h/a${character}b`;
      expect(rawPath(url)).toBe(path);
      expect(new URL(url).pathname).toBe(path);
    },
  );

  it.each(DOT_SEGMENTS)("%j keeps its dot segment as written (Java signs it as written)", (url, segment, at) => {
    expect(url.slice(at, at + segment.length)).toBe(segment);
    expect(rawPath(url)).toBe(/^[a-z]+:\/\/[^/?#]+([^?#]*)/.exec(url)![1]);
  });

  it.each(DOT_SEGMENTS)(
    "assertSendablePath: %j has a dot segment, which fetch removes before sending: TypeError",
    (url, segment, at) => {
      expect(() => assertSendablePath(url)).toThrow(
        new TypeError(`URL path would change when sent: dot segment ${JSON.stringify(segment)} at index ${at}`),
      );
      expect(new URL(url).pathname.split("/")).not.toContain(segment);
    },
  );

  it("assertSendablePath refuses the Java vector rows with a dot segment, and passes every path fetch sends as signed", () => {
    for (const v of V) {
      if (DOT_SEGMENT_ROWS.has(v.id))
        expect(() => assertSendablePath(v.url), v.id).toThrow(/^URL path would change when sent: dot segment /);
      else expect(() => assertSendablePath(v.url), v.id).not.toThrow();
    }
    const kept = [
      "https://h/a/.b",
      "https://h/a/b.",
      "https://h/a/...",
      "https://h/a/..b/",
      "https://h/a/%2e%2e%2e",
      "https://h/a/%252e%252e/b",
      "https://h/a?p=/../x",
      "https://h/a#/../x",
    ];
    for (const url of [...ACCEPTED.map(([url]) => url), ...kept]) {
      expect(() => assertSendablePath(url), url).not.toThrow();
      expect(new URL(url).pathname, url).toBe(rawPath(url));
    }
  });

  it("assertSendablePath refuses what rawPath refuses, with rawPath's error (a tab that would join `.` and `.`)", () => {
    expect(() => assertSendablePath("https://h/a/.\t./b")).toThrow(
      new TypeError('URL cannot be signed as sent: "\\t" at index 13'),
    );
    expect(new URL("https://h/a/.\t./b").pathname).toBe("/b");
    expect(() => assertSendablePath("/a/../b")).toThrow(new TypeError("Not an absolute URL (scheme://host/path)"));
  });

  // No host: URL parsing would take the first path segment as the host (https:///a/b is sent to a as /b).
  it.each(["not a url", "/relative", " https://h/a", "https:///a/b", "https:////h/p"])(
    "%j is not an absolute URL: TypeError",
    (url) => {
      expect(() => rawPath(url)).toThrow(new TypeError("Not an absolute URL (scheme://host/path)"));
    },
  );

  it.each<[string, string]>([
    ["https://h/a\tb", '"\\t" at index 11'],
    ["https://h/a\nb", '"\\n" at index 11'],
    ["https://h/a\rb", '"\\r" at index 11'],
    ["https://h/a\\b", '"\\\\" at index 11'],
    ["https://h/a ", '" " at index 11'],
    ["https://h/\ud800", '"\\ud800" at index 10'],
  ])("%j would change before sending: TypeError", (url, where) => {
    expect(() => rawPath(url)).toThrow(new TypeError(`URL cannot be signed as sent: ${where}`));
  });
});
