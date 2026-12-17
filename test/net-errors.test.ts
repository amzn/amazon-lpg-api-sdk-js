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
 * Network failure classification (src/http/net-errors.ts). Error shapes are the ones Node's fetch (undici),
 * node:net/node:tls, node:https and the AWS SDK's node:https handler (smithy) raise; rows marked (synthetic) are built
 * to reach one rule. Four come from real loopback connections.
 */
import { createServer, type Server } from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { classify, isSent, markSent, type NetFailure } from "../src/http/net-errors.js";

const SENT = Symbol.for("@amazon/amazon-lpg-api-sdk-js/requestSent");
/** fetch's shape: TypeError("fetch failed") with the socket error as cause. */
const fetchFailed = (cause: object) => Object.assign(new TypeError("fetch failed"), { cause });
const sys = (code: string, syscall?: string, message = `${syscall ?? "read"} ${code}`) =>
  Object.assign(new Error(message), { code, ...(syscall && { syscall }) });
/** Node's dual-stack (autoSelectFamily) connect failure: an AggregateError with the first code and no syscall. */
const dualStack = (code: string) =>
  Object.assign(
    new AggregateError(
      [sys(code, "connect", `connect ${code} ::1:443`), sys(code, "connect", `connect ${code} 127.0.0.1:443`)],
      "",
    ),
    { code },
  );
const r = (
  code: string | undefined,
  transient: boolean,
  sent: boolean,
  extra: Partial<NetFailure> = {},
): NetFailure => ({
  code,
  transient,
  timeout: code?.startsWith("ETIMEDOUT") ?? false,
  sent,
  ...extra,
});

describe("classify", () => {
  it.each<[string, unknown, NetFailure]>([
    // connect phase: provably never sent
    [
      "TLS handshake timeout: a connect timeout",
      fetchFailed(sys("ERR_TLS_HANDSHAKE_TIMEOUT", undefined, "TLS handshake timeout")),
      r("ETIMEDOUT_CONNECT", true, false),
    ],
    [
      "refused",
      fetchFailed(sys("ECONNREFUSED", "connect", "connect ECONNREFUSED 127.0.0.1:1")),
      r("ECONNREFUSED", true, false),
    ],
    ["DNS not found", fetchFailed(sys("ENOTFOUND", "getaddrinfo")), r("ENOTFOUND", true, false)],
    ["DNS try again", sys("EAI_AGAIN", "getaddrinfo"), r("EAI_AGAIN", true, false)],
    [
      "DNS codes without a syscall (only a lookup reports them) (synthetic)",
      { message: "getaddrinfo EAI_AGAIN h", cause: { code: "EAI_AGAIN" } },
      r("EAI_AGAIN", true, false),
    ],
    ["not found without a syscall (synthetic)", { code: "ENOTFOUND" }, r("ENOTFOUND", true, false)],
    [
      "undici connect timeout",
      fetchFailed({ name: "ConnectTimeoutError", code: "UND_ERR_CONNECT_TIMEOUT", message: "Connect Timeout Error" }),
      r("ETIMEDOUT_CONNECT", true, false),
    ],
    ["ETIMEDOUT in connect", sys("ETIMEDOUT", "connect"), r("ETIMEDOUT_CONNECT", true, false)],
    ["unreachable in connect", sys("ENETUNREACH", "connect"), r("ENETUNREACH", true, false)],
    [
      "timer, connect message (synthetic)",
      Object.assign(new Error("connect ETIMEDOUT 10.0.0.1:443"), { name: "TimeoutError" }),
      r("ETIMEDOUT_CONNECT", true, false),
    ],
    [
      "smithy socket timeout",
      Object.assign(
        new Error(
          "@smithy/node-http-handler - the request socket did not establish a connection with the server within the configured timeout of 1000 ms.",
        ),
        { name: "TimeoutError" },
      ),
      r("ETIMEDOUT_CONNECT", true, false),
    ],
    // after the connection: may have been processed
    ["reset", fetchFailed(sys("ECONNRESET")), r("ECONNRESET", true, true)],
    ["EPIPE", sys("EPIPE", "write"), r("ECONNRESET", true, true)],
    ["plain object without a message (synthetic)", { code: "ECONNRESET" }, r("ECONNRESET", true, true)],
    [
      "undici socket closed",
      fetchFailed({ name: "SocketError", code: "UND_ERR_SOCKET", message: "other side closed" }),
      r("ECONNRESET", true, true),
    ],
    [
      "headers timeout",
      fetchFailed({ code: "UND_ERR_HEADERS_TIMEOUT", message: "Headers Timeout Error" }),
      r("ETIMEDOUT_READ", true, true),
    ],
    [
      "body timeout",
      fetchFailed({ code: "UND_ERR_BODY_TIMEOUT", message: "Body Timeout Error" }),
      r("ETIMEDOUT_READ", true, true),
    ],
    ["ETIMEDOUT on read", sys("ETIMEDOUT", "read"), r("ETIMEDOUT_READ", true, true)],
    [
      "request timer",
      new DOMException("The operation was aborted due to timeout", "TimeoutError"),
      r("ETIMEDOUT_READ", true, true),
    ],
    ["unreachable mid-stream", sys("EHOSTUNREACH"), r("EHOSTUNREACH", true, true)],
    ["aborted", sys("ECONNABORTED"), r("ECONNABORTED", true, true)],
    // TLS: not transient (except a corrupted record, below); sent only when not a handshake failure
    [
      "certificate expired",
      fetchFailed(sys("CERT_HAS_EXPIRED", undefined, "certificate has expired")),
      r("CERT_HAS_EXPIRED", false, false),
    ],
    ["self-signed", sys("DEPTH_ZERO_SELF_SIGNED_CERT"), r("DEPTH_ZERO_SELF_SIGNED_CERT", false, false)],
    ["altname", sys("ERR_TLS_CERT_ALTNAME_INVALID"), r("ERR_TLS_CERT_ALTNAME_INVALID", false, false)],
    [
      "handshake alert",
      sys("ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE"),
      r("ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE", false, false),
    ],
    [
      "protocol version",
      sys("ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION"),
      r("ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION", false, false),
    ],
    [
      "reset during handshake",
      sys("ECONNRESET", undefined, "Client network socket disconnected before secure TLS connection was established"),
      r("ECONNRESET", true, false),
    ],
    // a corrupted TLS record is a reset: transient; the phase decides whether it may have been sent
    ["bad record MAC mid-stream", sys("ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC"), r("ECONNRESET", true, true)],
    ["bad record type mid-stream", sys("ERR_SSL_BAD_RECORD_TYPE"), r("ECONNRESET", true, true)],
    [
      "bad record MAC with a connect sign (synthetic)",
      sys("ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC", "connect"),
      r("ECONNRESET", true, false),
    ],
    [
      "TLS error without a connect sign (handshake or later): may have been sent",
      sys("ERR_SSL_WRONG_VERSION_NUMBER"),
      r("ERR_SSL_WRONG_VERSION_NUMBER", false, true),
    ],
    [
      "TLS error with a connect sign (synthetic)",
      sys("ERR_SSL_WRONG_VERSION_NUMBER", "connect"),
      r("ERR_SSL_WRONG_VERSION_NUMBER", false, false),
    ],
    // Node's dual-stack connect: the per-address errors carry the connect sign
    ["dual-stack refused", fetchFailed(dualStack("ECONNREFUSED")), r("ECONNREFUSED", true, false)],
    ["dual-stack connect timeout", fetchFailed(dualStack("ETIMEDOUT")), r("ETIMEDOUT_CONNECT", true, false)],
    // proxies: refused before anything reached the LPG API
    [
      "undici proxy 407",
      fetchFailed({
        name: "RequestAbortedError",
        code: "UND_ERR_ABORTED",
        message: "Proxy response (407) !== 200 when HTTP Tunneling",
      }),
      r("EPROXY", false, false, { proxyStatus: 407 }),
    ],
    [
      "node:https proxy 403",
      Object.assign(new Error("Failed to establish tunnel to h:443 via http://p:3128: HTTP/1.1 403 Forbidden"), {
        code: "ERR_PROXY_TUNNEL",
      }),
      r("EPROXY", false, false, { proxyStatus: 403 }),
    ],
    // a proxy 5xx: it could not reach the LPG API; a retry may succeed
    [
      "undici proxy 502",
      fetchFailed({ code: "UND_ERR_ABORTED", message: "Proxy response (502) !== 200 when HTTP Tunneling" }),
      r("EPROXY", true, false, { proxyStatus: 502 }),
    ],
    [
      "node:https proxy 504",
      new Error("Failed to establish tunnel to h:443 via proxy: received HTTP/1.1 504 Gateway Timeout"),
      r("EPROXY", true, false, { proxyStatus: 504 }),
    ],
    // unknown: not transient, may have been sent
    ["unknown code", sys("ESOMETHING"), r("ESOMETHING", false, true)],
    ["no code", new Error("boom"), r(undefined, false, true)],
    [
      "empty code (synthetic)",
      Object.assign(new Error("x"), { code: "", cause: sys("ECONNRESET") }),
      r("ECONNRESET", true, true),
    ],
    ["not an object (synthetic)", "fetch failed", r(undefined, false, true)],
    ["null (synthetic)", null, r(undefined, false, true)],
    // its own stable codes read back as they are; TLS codes matched exactly (case and the ERR_TLS_/ERR_SSL_ prefix)
    ["a stable read timeout (synthetic)", { code: "ETIMEDOUT_READ" }, r("ETIMEDOUT_READ", true, true)],
    ["a stable connect timeout (synthetic)", { code: "ETIMEDOUT_CONNECT" }, r("ETIMEDOUT_CONNECT", true, false)],
    ["a lower-case certificate code (synthetic)", { code: "cert_has_expired" }, r("cert_has_expired", false, true)],
    [
      "HANDSHAKE outside an ERR_SSL_ code (synthetic)",
      { code: "X_HANDSHAKE_FAILURE" },
      r("X_HANDSHAKE_FAILURE", false, true),
    ],
  ])("%s", (_, e, expected) => {
    expect(classify(e)).toEqual(expected);
  });

  it("the outermost code wins; a connect sign counts on its level and below, not on a deeper failure with its own code", () => {
    // A reset reported over an earlier connect failure: may have been sent.
    expect(
      classify(Object.assign(new Error("x"), { code: "ECONNRESET", cause: sys("ECONNREFUSED", "connect") })),
    ).toEqual(r("ECONNRESET", true, true));
    // A deeper error with the same code, or with none, is the same failure.
    expect(classify(Object.assign(new Error("x"), { code: "ETIMEDOUT", cause: sys("ETIMEDOUT", "connect") }))).toEqual(
      r("ETIMEDOUT_CONNECT", true, false),
    );
    expect(
      classify(
        Object.assign(new Error("x"), { code: "ETIMEDOUT", cause: { message: "connect ETIMEDOUT 10.0.0.1:443" } }),
      ),
    ).toEqual(r("ETIMEDOUT_CONNECT", true, false));
    // A sign above the code's level does not count.
    expect(classify({ syscall: "connect", cause: { code: "ETIMEDOUT" } })).toEqual(r("ETIMEDOUT_READ", true, true));
    expect(classify(fetchFailed(fetchFailed({ name: "TimeoutError", message: "t" })))).toEqual(
      r("ETIMEDOUT_READ", true, true),
    );
  });

  it("a deeper failure with a code of its own ends the signs: nothing at or below it counts", () => {
    const reset = (cause: object) => Object.assign(new Error("x"), { code: "ECONNRESET", cause });
    expect(
      classify(reset({ code: "UND_ERR_ABORTED", message: "Proxy response (502) !== 200 when HTTP Tunneling" })),
    ).toEqual(r("ECONNRESET", true, true));
    expect(
      classify(reset({ code: "EAI_AGAIN", cause: { syscall: "getaddrinfo", message: "getaddrinfo EAI_AGAIN h" } })),
    ).toEqual(r("ECONNRESET", true, true));
    // A proxy sign above the code's level does not count either.
    expect(classify({ message: "Proxy response (407)", cause: { code: "ECONNRESET" } })).toEqual(
      r("ECONNRESET", true, true),
    );
  });

  it("never throws: a level whose members cannot be read ends the walk", () => {
    const throwingCause = Object.defineProperty(sys("ECONNRESET"), "cause", {
      get() {
        throw new Error("getter");
      },
    });
    expect(classify(throwingCause)).toEqual(r("ECONNRESET", true, true));
    expect(isSent(throwingCause)).toBe(false);
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    expect(classify(fetchFailed(revoked.proxy))).toEqual(r(undefined, false, true));
    expect(isSent(revoked.proxy)).toBe(false);
    expect(isSent(markSent(throwingCause))).toBe(true);
  });

  // Every entry of these code tables, so dropping one fails a test (the lists are copied here on purpose).
  it.each(["EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "ENETDOWN", "EHOSTDOWN", "ECONNABORTED"])(
    "%s is transient, reported as is",
    (code) => {
      expect(classify(sys(code)).code).toBe(code);
      expect(classify(sys(code)).transient).toBe(true);
    },
  );

  it.each([
    ["ECONNREFUSED", "ECONNREFUSED"],
    ["ENOTFOUND", "ENOTFOUND"],
    ["EAI_AGAIN", "EAI_AGAIN"],
    ["UND_ERR_CONNECT_TIMEOUT", "ETIMEDOUT_CONNECT"],
  ])("%s is never sent, even without a syscall", (code, as) => {
    expect(classify({ code })).toEqual(r(as, true, false));
  });

  it.each([
    "ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE",
    "ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION",
    "ERR_SSL_UNSUPPORTED_PROTOCOL",
    "ERR_SSL_NO_PROTOCOLS_AVAILABLE",
    "ERR_SSL_NO_SHARED_CIPHER",
    "ERR_SSL_TLSV1_ALERT_NO_APPLICATION_PROTOCOL",
  ])("%s is a handshake failure: not transient, never sent", (code) => {
    expect(classify({ code })).toEqual(r(code, false, false));
  });

  it("a TLS record corrupted after the request was sent classifies the same on Node 24 and Node 26", () => {
    // Recorded shapes: what fetch raised for one POST whose response stream got a forged TLS record, and one that got
    // plain text, on a loopback TLS server. Node 24.5 reports both as a closed socket; Node 26.15 reports OpenSSL's error.
    const openssl = (code: string, reason: string, where: string) =>
      Object.assign(new Error(`00EA8F667A7F0000:error:0A000000:SSL routines:${where}:${reason}\n`), {
        library: "SSL routines",
        reason,
        code,
      });
    const node24 = fetchFailed({ name: "SocketError", code: "UND_ERR_SOCKET", message: "other side closed" });
    const node26 = [
      fetchFailed(
        openssl(
          "ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC",
          "decryption failed or bad record mac",
          "tls_get_more_records",
        ),
      ),
      fetchFailed(openssl("ERR_SSL_BAD_RECORD_TYPE", "bad record type", "tls13_validate_record_header")),
    ];
    for (const e of [node24, ...node26]) expect(classify(e)).toEqual(r("ECONNRESET", true, true));
    // Other TLS codes keep their code and are not transient: another record-layer code, the peer's bad_record_mac
    // alert, a code that only starts like a mapped one, and a certificate failure (never transient).
    const others = [
      "ERR_SSL_WRONG_VERSION_NUMBER",
      "ERR_SSL_DECRYPTION_FAILED",
      "ERR_SSL_SSLV3_ALERT_BAD_RECORD_MAC",
      "ERR_SSL_BAD_RECORD_TYPE_X",
      "CERT_HAS_EXPIRED",
    ];
    for (const code of others) {
      expect(classify(fetchFailed(sys(code))).transient).toBe(false);
    }
  });

  it("reads at most 6 levels of causes", () => {
    const chain = (depth: number, inner: object) => {
      let e: object = inner;
      for (let i = 0; i < depth; i++) e = { message: "wrap", cause: e };
      return e;
    };
    expect(classify(chain(5, sys("ECONNREFUSED", "connect")))).toEqual(r("ECONNREFUSED", true, false));
    expect(classify(chain(6, sys("ECONNREFUSED", "connect")))).toEqual(r(undefined, false, true));
  });

  it("a failure after a response arrived (a later redirect hop) was sent, even in the connect phase", () => {
    expect(classify(markSent(sys("ECONNREFUSED", "connect")))).toEqual(r("ECONNREFUSED", true, true));
    expect(classify(markSent(new Error("Proxy response (407)")))).toEqual(
      r("EPROXY", false, true, { proxyStatus: 407 }),
    );
    expect(classify(markSent(sys("CERT_HAS_EXPIRED")))).toEqual(r("CERT_HAS_EXPIRED", false, true));
  });

  it("keeps the first proxy status and ignores proxy-like text beyond 500 characters", () => {
    expect(
      classify({ message: "Proxy response (502) x", cause: { message: "Proxy response (407) y" } }).proxyStatus,
    ).toBe(502);
    expect(classify(new Error(`establish tunnel ${"x".repeat(499)} HTTP/1.1 407`)).code).toBeUndefined(); // a 501-character gap
    expect(classify(new Error(`establish tunnel ${"x".repeat(498)} HTTP/1.1 407`)).proxyStatus).toBe(407); // a 500-character gap
  });

  it("a code that names an Object.prototype member is just an unknown code (no throw)", () => {
    for (const code of ["constructor", "toString", "valueOf", "__proto__", "hasOwnProperty"]) {
      expect(classify({ code }), code).toEqual({ code, transient: false, timeout: false, sent: true });
      expect(classify({ code, syscall: "connect" }), code).toEqual({
        code,
        transient: false,
        timeout: false,
        sent: false,
      });
    }
  });

  it("timeout is reported for the timeout codes only, not for a TimeoutError name next to another code", () => {
    expect(classify({ name: "TimeoutError", code: "ECONNRESET" })).toEqual({
      code: "ECONNRESET",
      transient: true,
      timeout: false,
      sent: true,
    });
    expect(classify({ name: "TimeoutError" })).toEqual({
      code: "ETIMEDOUT_READ",
      transient: true,
      timeout: true,
      sent: true,
    });
    expect(classify({ code: "ETIMEDOUT", syscall: "connect" })).toEqual({
      code: "ETIMEDOUT_CONNECT",
      transient: true,
      timeout: true,
      sent: false,
    });
  });
});

describe("markSent / isSent", () => {
  it("never throws: a value that refuses the mark is wrapped", () => {
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    const refusing = new Proxy(new Error("x"), { defineProperty: () => false });
    for (const v of [revoked.proxy, refusing]) {
      const out = markSent(v) as Error;
      expect([out.message, out.cause === v, isSent(out)]).toEqual([
        "Request failed after a response was received (the request was sent)",
        true,
        true,
      ]);
    }
  });

  it("marks the error itself, without an enumerable property", () => {
    const e = new Error("x");
    expect(markSent(e)).toBe(e);
    expect(isSent(e)).toBe(true);
    expect(Object.getOwnPropertyDescriptor(e, SENT)).toEqual({
      value: true,
      writable: false,
      enumerable: false,
      configurable: false,
    });
  });

  it("wraps what cannot carry the mark, keeping it as the cause", () => {
    for (const v of [Object.freeze(new Error("frozen")), "text", 42, null]) {
      const out = markSent(v) as Error;
      expect(out.message).toBe("Request failed after a response was received (the request was sent)");
      expect(out.cause).toBe(v);
      expect(isSent(out)).toBe(true);
    }
  });

  it("finds a mark up to 6 levels down the cause chain, and only a true mark", () => {
    let e: object = markSent(new Error("inner")) as object;
    for (let i = 0; i < 5; i++) e = { cause: e };
    expect(isSent(e)).toBe(true);
    expect(isSent({ cause: e })).toBe(false);
    expect([isSent(new Error("x")), isSent({ [SENT]: "yes" }), isSent(undefined)]).toEqual([false, false, false]);
  });
});

describe("real failures on loopback", () => {
  let server: Server;
  let base: string;
  beforeAll(async () => {
    server = createServer((req) => {
      if (req.url === "/reset") req.socket.destroy();
      // "/hang": never answers
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((ok) => server.close(() => ok()));
  });
  const failure = (p: Promise<unknown>) =>
    p.then(
      () => expect.unreachable(),
      (e: unknown) => e,
    );

  it("connection refused: transient, never sent", async () => {
    // The port is closed again before the fetch; another process could take it in that gap (rare).
    const closed = createServer();
    await new Promise<void>((ok) => closed.listen(0, "127.0.0.1", ok));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((ok) => closed.close(ok));
    expect(classify(await failure(fetch(`http://127.0.0.1:${port}/`)))).toEqual(r("ECONNREFUSED", true, false));
  });

  it("TLS connection dropped during the handshake: transient, never sent", async () => {
    // Read the ClientHello, then close: the client always sees the close before the handshake completes.
    const tcp = createTcpServer((socket) => socket.once("data", () => socket.end()));
    await new Promise<void>((ok) => tcp.listen(0, "127.0.0.1", ok));
    try {
      const e = await failure(fetch(`https://127.0.0.1:${(tcp.address() as AddressInfo).port}/`));
      expect(classify(e)).toEqual(r("ECONNRESET", true, false));
    } finally {
      await new Promise((ok) => tcp.close(ok));
    }
  });

  it("connection dropped after the request: transient, may have been processed", async () => {
    expect(classify(await failure(fetch(`${base}/reset`)))).toEqual(r("ECONNRESET", true, true));
  });

  it("request timer: a read timeout, may have been processed", async () => {
    expect(classify(await failure(fetch(`${base}/hang`, { signal: AbortSignal.timeout(100) })))).toEqual(
      r("ETIMEDOUT_READ", true, true),
    );
  });
});
