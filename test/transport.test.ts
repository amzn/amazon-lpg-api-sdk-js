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
 * The default transport (src/http/transport.ts) against loopback servers: the request as sent and the response as
 * returned, the charset, the 16 MiB body cap, the one GET re-send, redirects as google-http-client follows them (plus
 * the TS rules: same origin only, schemes, user info, the hop limit) and the deadline. Three cases run fetch through a
 * CONNECT proxy that refuses or closes, in a child process (NODE_USE_ENV_PROXY); the re-coding of undici's connect
 * errors is also tested in process.
 */
import { execFile } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { statSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { LPGInvalidResponseError } from "../src/errors/errors.js";
import { classify, isSent } from "../src/http/net-errors.js";
import {
  charsetOf,
  DEFAULT_TIMEOUT_MS,
  fetchTransport,
  followable,
  type TransportRequest,
} from "../src/http/transport.js";
import { failure } from "./setup/failure.js";
import { closedPort, listen, refusingProxy, serve } from "./setup/loopback.js";

const CAP = 16 * 1024 * 1024;
/** The code undici 8.6 gives a CONNECT the proxy closed (the transport re-codes undici 7's error to it). */
const TUNNEL_CLOSED_CODE = "UND_ERR_PRX_CONN";
const CREDENTIALS = {
  authorization: "AWS4-HMAC-SHA256 Credential=AKID/x, Signature=s",
  "x-api-key": "partner-api-key",
  "x-amz-security-token": "token",
};
const signed = (url: string, over: Partial<TransportRequest> = {}): TransportRequest => ({
  method: "GET",
  url,
  headers: { host: "127.0.0.1", "x-amz-date": "20260101T000000Z", ...CREDENTIALS },
  ...over,
});
const send = (req: TransportRequest, timeoutMs = 5_000) => fetchTransport(req, { timeoutMs });
/** Replaces fetch for one call of `body` (a fetch result the loopback servers cannot produce). */
async function withFetch<T>(stub: typeof fetch, body: () => Promise<T>): Promise<T> {
  vi.stubGlobal("fetch", stub);
  try {
    return await body();
  } finally {
    vi.unstubAllGlobals();
  }
}

interface Seen {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}
/** A server that records every request (body included), then answers the n-th one (from 0) with `answer`. */
async function recording(
  answer: (n: number, res: ServerResponse, req: IncomingMessage) => void,
): Promise<{ base: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const base = await serve((req, res) => {
    let body = "";
    req.setEncoding("utf8").on("data", (d: string) => (body += d));
    req.on("end", () =>
      answer(seen.push({ method: req.method!, url: req.url!, headers: req.headers, body }) - 1, res, req),
    );
  });
  return { base, seen };
}

describe("request and response", () => {
  it("sends method, URL, headers and body as given (fetch sets host and content-length itself)", async () => {
    const { base, seen } = await recording((_, res) =>
      res.writeHead(201, "Made", { "x-amzn-RequestId": "r-1", "content-type": "application/json" }).end('{"ok":true}'),
    );
    const req = signed(`${base}/v1.1/offers?x=1`, { method: "POST", body: '{"a":"é"}' });
    req.headers["content-type"] = "application/json";
    req.headers["content-length"] = "1";
    const res = await send(req);
    expect(res).toEqual({
      status: 201,
      statusText: "Made",
      headers: expect.objectContaining({ "x-amzn-requestid": "r-1" }),
      body: '{"ok":true}',
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: "POST", url: "/v1.1/offers?x=1", body: '{"a":"é"}' });
    expect(seen[0]!.headers).toMatchObject({
      ...CREDENTIALS,
      host: base.slice(7),
      "content-length": "10",
      "x-amz-date": "20260101T000000Z",
    });
  });

  it("returns any status as a response, a 204 with an empty body, and header names as own data members", async () => {
    const { base } = await recording((n, res) =>
      n === 0 ? res.setHeader("__proto__", "x").writeHead(500).end("boom") : res.writeHead(204).end(),
    );
    const r500 = await send(signed(base));
    expect([r500.status, r500.statusText, r500.body]).toEqual([500, "Internal Server Error", "boom"]);
    expect(Object.getOwnPropertyDescriptor(r500.headers, "__proto__")?.value).toBe("x");
    expect(Object.getPrototypeOf(r500.headers)).toBe(Object.prototype);
    expect((await send(signed(base))).body).toBe("");
  });

  it("reads the charset label of a Content-Type", () => {
    const rows: [string | undefined, string | undefined][] = [
      ["application/json; charset=ISO-8859-1", "ISO-8859-1"],
      ['text/plain;CHARSET = "utf-16le"', "utf-16le"],
      ["application/json", undefined],
      [undefined, undefined],
    ];
    for (const [ct, want] of rows) expect(charsetOf(ct), String(ct)).toBe(want);
  });

  it("fails an unparsable URL as fetch does", async () => {
    expect(await failure(send(signed("not a url")))).toBeInstanceOf(TypeError);
  });

  it.each<[string, Buffer, string]>([
    ["application/json; charset=iso-8859-1", Buffer.from('{"m":"café"}', "latin1"), '{"m":"café"}'],
    ["application/json; charset=utf-16le", Buffer.from('{"m":"é"}', "utf16le"), '{"m":"é"}'],
    ["application/json", Buffer.from('{"m":"1 000 €"}'), '{"m":"1 000 €"}'],
    ["application/json; charset=x-unknown", Buffer.from('{"m":"é"}'), '{"m":"é"}'],
  ])("decodes the body as %s (UTF-8 when none or unknown)", async (ct, bytes, text) => {
    const { base } = await recording((_, res) => res.writeHead(400, { "content-type": ct }).end(bytes));
    expect((await send(signed(base))).body).toBe(text);
  });
});

describe("16 MiB body cap (after content decoding)", () => {
  const tooLarge = async (answer: (res: ServerResponse) => void) => {
    const { base } = await recording((_, res) => answer(res));
    const e = await failure(send(signed(base)));
    expect(e).toBeInstanceOf(LPGInvalidResponseError);
    expect(e.message).toBe(`Invalid response: the body exceeds ${CAP} bytes`);
    expect(isSent(e)).toBe(true);
    return e as LPGInvalidResponseError;
  };

  it("refuses a declared Content-Length over the cap before reading, with the status and headers", async () => {
    // One byte of the body is sent, then nothing: only a refusal before reading ends the call.
    const e = await tooLarge((res) =>
      res.writeHead(500, { "content-length": String(CAP + 1), "x-amzn-requestid": "r-2" }).write("a"),
    );
    expect([e.status, e.requestId, e.headers?.["content-length"]]).toEqual([500, "r-2", String(CAP + 1)]);
  });

  it("does not trust the declared length of an encoded body (its compressed size)", async () => {
    const res = new Response("small", { headers: { "content-encoding": "gzip", "content-length": String(CAP + 1) } });
    expect(
      (
        await withFetch(
          async () => res,
          () => send(signed("http://127.0.0.1:1/")),
        )
      ).body,
    ).toBe("small");
  });

  it("refuses a chunked body, an uncompressed body without a usable length and a gzip body that decode over the cap", async () => {
    const chunk = Buffer.alloc(1024 * 1024, 0x61);
    await tooLarge((res) => {
      res.writeHead(200);
      for (let i = 0; i < 16; i++) res.write(chunk);
      res.end("a");
    });
    // content-encoding identity: the declared length is not trusted up front, the streamed count is.
    await tooLarge((res) =>
      res
        .writeHead(200, { "content-encoding": "identity", "content-length": String(CAP + 1) })
        .end(Buffer.alloc(CAP + 1)),
    );
    const bomb = gzipSync(Buffer.alloc(CAP + 1));
    await tooLarge((res) =>
      res.writeHead(200, { "content-encoding": "gzip", "content-length": String(bomb.length) }).end(bomb),
    );
  });

  it("still reports the cap when cancelling the body fails", async () => {
    // Never closes (a closed stream's cancel succeeds): the cancel itself fails.
    const stream = (chunks: Uint8Array[]) =>
      new ReadableStream<Uint8Array>({
        pull: (c) => void (chunks.length && c.enqueue(chunks.shift()!)),
        cancel: () => Promise.reject(new Error("cancel failed")),
      });
    for (const [headers, chunks] of [
      [{ "content-length": String(CAP + 1) }, []],
      [{}, [new Uint8Array(CAP), new Uint8Array(1)]],
    ] as const) {
      const e = await withFetch(
        async () => new Response(stream([...chunks]), { status: 200, headers }),
        () => failure(send(signed("http://127.0.0.1:1/"))),
      );
      expect(e.message).toBe(`Invalid response: the body exceeds ${CAP} bytes`);
    }
  });

  it("reads a body of exactly the cap", async () => {
    const { base } = await recording((_, res) =>
      res.writeHead(200, { "content-length": String(CAP) }).end(Buffer.alloc(CAP, 0x61)),
    );
    expect((await send(signed(base))).body.length).toBe(CAP);
  });
});

describe("one silent re-send of a GET whose open connection was reset before the response headers (as the JDK)", () => {
  /** Resets the connection of the first `resets` requests, then answers 200. */
  const resetting = (resets: number) =>
    recording((n, res, req) => (n < resets ? req.socket.destroy() : res.writeHead(200).end("ok")));

  it("re-sends a GET once", async () => {
    const { base, seen } = await resetting(1);
    expect((await send(signed(base))).body).toBe("ok");
    expect(seen.map((s) => s.method)).toEqual(["GET", "GET"]);
    const twice = await resetting(2);
    expect(classify(await failure(send(signed(twice.base)))).code).toBe("ECONNRESET");
    expect(twice.seen).toHaveLength(2);
  });

  it("does not re-send a reset during connect or the TLS handshake (never sent), nor one after the deadline", async () => {
    const handshake = () =>
      Object.assign(new TypeError("fetch failed"), {
        cause: {
          code: "ECONNRESET",
          message: "Client network socket disconnected before secure TLS connection was established",
        },
      });
    let n = 0;
    const e = await withFetch(
      async () => Promise.reject((n++, handshake())),
      () => failure(send(signed("https://127.0.0.1:1/"))),
    );
    expect([n, classify(e).sent]).toEqual([1, false]);
    // A reset that arrives once this call's own deadline has fired.
    const late: typeof fetch = (_, init) =>
      new Promise((_, ko) => {
        const reset = () => ko(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }));
        if (init!.signal!.aborted) reset();
        else init!.signal!.addEventListener("abort", reset);
      });
    n = 0;
    await withFetch(
      (u, i) => (n++, late(u, i)),
      () => failure(send(signed("http://127.0.0.1:1/"), 50)),
    );
    expect(n).toBe(1);
  });

  it("counts a failed re-send as possibly processed (the first attempt may have reached the server)", async () => {
    const reset = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
    const refused = () =>
      Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED", syscall: "connect" } });
    let n = 0;
    const e = await withFetch(
      async () => Promise.reject(n++ === 0 ? reset : refused()),
      () => failure(send(signed("http://127.0.0.1:1/"))),
    );
    expect([n, classify(refused()).sent, classify(e).sent]).toEqual([2, false, true]);
  });

  it.each(["POST", "PUT"] as const)("never re-sends a %s (google-http-client streams it)", async (method) => {
    const { base, seen } = await resetting(1);
    expect(classify(await failure(send(signed(base, { method, body: "{}" })))).code).toBe("ECONNRESET");
    expect(seen).toHaveLength(1);
  });

  it("does not re-send after the response headers arrived, nor after a timeout", async () => {
    const cut = await recording((_, res, req) => {
      res.writeHead(200, { "content-length": "100" }).write("partial");
      setTimeout(() => req.socket.destroy(), 20);
    });
    expect(isSent(await failure(send(signed(cut.base))))).toBe(true);
    expect(cut.seen).toHaveLength(1);
    const silent = await recording(() => undefined);
    const e = await failure(send(signed(silent.base), 300));
    expect(classify(e)).toMatchObject({ code: "ETIMEDOUT_READ", sent: true });
    expect(silent.seen).toHaveLength(1);
    // The deadline covers a body that stalls after the headers too.
    const stalled = await recording((_, res) => res.writeHead(200, { "content-length": "10" }).write("par"));
    expect(classify(await failure(send(signed(stalled.base), 300))).code).toBe("ETIMEDOUT_READ");
  });

  it("refuses a timeoutMs that is not an integer from 1 to 2^31 - 1", async () => {
    const refused = new TypeError("timeoutMs must be an integer from 1 to 2147483647");
    for (const t of [0, -1, 1.5, Number.NaN, 2 ** 31])
      await expect(send(signed("http://127.0.0.1:1/"), t), String(t)).rejects.toThrow(refused);
  });

  it("leaves a first-hop connect failure unmarked (never sent)", async () => {
    const e = await failure(send(signed(`http://127.0.0.1:${await closedPort()}/`)));
    expect(classify(e)).toMatchObject({ code: "ECONNREFUSED", sent: false });
  });
});

describe("redirects", () => {
  it("follows only within the origin: https, or http on a loopback host; never to user info", () => {
    const rows: [string, string, boolean][] = [
      ["https://lpg.example/a", "https://lpg.example/b", true],
      ["https://lpg.example/a", "https://LPG.example:443/b?c", true],
      ["https://lpg.example/a", "https://other.example/b", false],
      ["https://lpg.example/a", "https://api.lpg.example/b", false],
      ["https://lpg.example/a", "https://lpg.example:8443/b", false],
      ["https://lpg.example/a", "http://lpg.example/b", false],
      ["https://lpg.example/a", "data:text/plain,x", false],
      ["https://lpg.example/a", "ftp://lpg.example/b", false],
      ["http://127.0.0.1:1/a", "http://127.0.0.1:1/b", true],
      ["http://[::1]:1/a", "http://[::1]:1/b", true],
      ["http://localhost:1/a", "http://localhost:1/b", true],
      ["http://127.0.0.1:1/a", "http://127.0.0.1:2/b", false],
      ["http://127.0.0.1:1/a", "http://[::1]:1/b", false],
      ["http://[::1]:1/a", "http://localhost:1/b", false],
      ["http://127.0.0.1:1/a", "http://lpg.example/b", false],
      ["http://lpg.example/a", "http://lpg.example/b", false],
      ["http://127.0.0.1:1/a", "https://127.0.0.1:1/b", false],
      ["https://lpg.example/a", "https://u@lpg.example/b", false],
      ["https://lpg.example/a", "https://:p@lpg.example/b", false],
    ];
    for (const [from, to, want] of rows) expect(followable(new URL(from), new URL(to)), `${from} -> ${to}`).toBe(want);
  });

  it.each([301, 302, 307, 308])(
    "follows a %i on the same origin with the method and body, without Authorization",
    async (status) => {
      const { base, seen } = await recording((n, res) =>
        n === 0 ? res.writeHead(status, { location: "/next?q=1" }).end() : res.writeHead(200).end("done"),
      );
      const req = signed(`${base}/first`, { method: "POST", body: '{"a":1}' });
      req.headers["content-type"] = "application/json";
      expect((await send(req)).body).toBe("done");
      expect(seen.map((s) => [s.method, s.url, s.body])).toEqual([
        ["POST", "/first", '{"a":1}'],
        ["POST", "/next?q=1", '{"a":1}'],
      ]);
      expect(seen[1]!.headers).toMatchObject({
        "x-api-key": "partner-api-key",
        "x-amz-security-token": "token",
        "content-type": "application/json",
      });
      expect(seen[1]!.headers.authorization).toBeUndefined();
    },
  );

  it("turns a 303 into a GET without a body, Content-Type or Authorization", async () => {
    const { base, seen } = await recording((n, res) =>
      n === 0 ? res.writeHead(303, { location: "/see" }).end() : res.writeHead(200).end("got"),
    );
    const req = signed(base, { method: "PUT", body: "{}" });
    req.headers["content-type"] = "application/json";
    expect((await send(req)).body).toBe("got");
    expect(seen.map((s) => [s.method, s.body, s.headers["content-type"], s.headers["content-length"]])).toEqual([
      ["PUT", "{}", "application/json", "2"],
      ["GET", "", undefined, undefined],
    ]);
    expect([seen[0]!.headers.authorization, seen[1]!.headers.authorization]).toEqual([
      CREDENTIALS.authorization,
      undefined,
    ]);
  });

  it.each([301, 302, 303, 307, 308])(
    "returns a %i to another origin as it is (Java follows it): nothing is sent there",
    async (status) => {
      const other = await recording((_, res) => res.writeHead(200).end("there"));
      const localhost = other.base.replace("127.0.0.1", "localhost"); // the same server under another host name
      for (const location of [`${other.base}/z`, `${localhost}/z`, "//localhost:1/z"]) {
        const { base, seen } = await recording((_, res) => res.writeHead(status, { location }).end());
        const res = await send(signed(base, { method: "POST", body: "{}" }));
        expect([res.status, res.headers.location, seen.length], location).toEqual([status, location, 1]);
      }
      expect(other.seen).toHaveLength(0);
    },
  );

  it("returns the 3xx for another status, no Location, a scheme change, user info or an unparsable Location", async () => {
    const rows: [number, (host: string) => string | undefined][] = [
      [300, () => "/x"],
      [304, () => "/x"],
      [302, () => undefined],
      [302, (host) => `https://${host}/x`],
      [302, () => "data:text/plain,x"],
      [302, (host) => `http://u@${host}/x`],
      [302, (host) => `http://:p@${host}/x`],
      [302, () => "http://[bad"],
    ];
    for (const [status, locationFor] of rows) {
      let location: string | undefined;
      const { base, seen } = await recording((_, res, req) => {
        location = locationFor(req.headers.host!); // user info and the scheme change on the server's own host and port
        res.writeHead(status, location === undefined ? {} : { location }).end();
      });
      const res = await send(signed(base));
      expect([res.status, res.headers.location, seen.length], String(location)).toEqual([status, location, 1]);
    }
  });

  it("follows at most 10 redirects, then returns the 3xx", async () => {
    const { base, seen } = await recording((n, res) => res.writeHead(302, { location: `/hop${n + 1}` }).end());
    const res = await send(signed(base));
    expect([res.status, res.headers.location, seen.length]).toEqual([302, "/hop11", 11]);
  });

  it("counts a failure after a redirect as possibly processed, even a refused connection", async () => {
    // The server answers a 307 to itself, then stops listening: the hop's connection is refused.
    const server = createServer((_, res) => {
      res.writeHead(307, { location: "/again", connection: "close" }).end();
      server.close();
      server.closeAllConnections();
    });
    const e = await failure(send(signed(`http://127.0.0.1:${await listen(server)}/`, { method: "POST", body: "{}" })));
    expect(classify(e)).toMatchObject({ code: "ECONNREFUSED", sent: true });
  });

  it("bounds the whole call, redirects included, by one deadline (each hop alone would fit)", async () => {
    const { base, seen } = await recording((n, res) =>
      setTimeout(() => (n === 0 ? res.writeHead(302, { location: "/slow" }).end() : res.writeHead(200).end()), 600),
    );
    expect(classify(await failure(send(signed(base), 1_000))).code).toBe("ETIMEDOUT_READ");
    expect(seen).toHaveLength(2);
  });
});

describe("environment", () => {
  it("defaults to a 20 s deadline (google-http-client's 20 s connect and read timeouts)", () => {
    expect(DEFAULT_TIMEOUT_MS).toBe(20_000);
  });

  /**
   * Runs `code` in a child with NODE_USE_ENV_PROXY, HTTPS_PROXY=`proxyUrl` and the net guard (only loopback hosts are
   * reachable). `code` sees the built `fetchTransport`, `classify`, `isSent` and `send` (npm test builds dist/ first)
   * and prints one `RESULT <json>` line, whose value this returns.
   */
  async function inProxiedChild(proxyUrl: string, code: string): Promise<unknown> {
    const root = join(import.meta.dirname, "..");
    // The build writes all of dist/ at once, so the two entry files stand for it.
    const built = (f: string) => {
      const dist = join(root, "dist/esm", `${f}.js`);
      if ((statSync(dist, { throwIfNoEntry: false })?.mtimeMs ?? 0) < statSync(join(root, "src", `${f}.ts`)).mtimeMs) {
        throw new Error(`${dist} is missing or older than its source: run \`npm run build\` first`);
      }
      return JSON.stringify(pathToFileURL(dist).href);
    };
    const child = `
      const { fetchTransport } = await import(${built("http/transport")});
      const { classify, isSent } = await import(${built("http/net-errors")});
      const { send } = await import(${built("http/request-handler")});
      ${code}
      process.exit(0);`;
    // The vitest config already scrubs the proxy variables; set them here so the child cannot inherit any: a
    // non-empty NO_PROXY that matches nothing, because an empty one falls back to no_proxy.
    const env: Record<string, string | undefined> = {
      ...process.env,
      NODE_USE_ENV_PROXY: "1",
      HTTPS_PROXY: proxyUrl,
      NO_PROXY: "none.invalid",
    };
    for (const k of ["https_proxy", "http_proxy", "HTTP_PROXY", "no_proxy"]) delete env[k];
    const guard = pathToFileURL(join(root, "test/setup/net-guard-core.mjs")).href;
    const out = await new Promise<string>((ok, ko) =>
      execFile(
        process.execPath,
        ["--import", guard, "--input-type=module", "-e", child],
        { env, timeout: 15_000, killSignal: "SIGKILL" },
        (e, stdout) => (e ? ko(e) : ok(stdout)),
      ),
    );
    return JSON.parse(/^RESULT (.*)$/m.exec(out)![1]!);
  }

  /**
   * One `method` call of the built transport to a loopback target, through the proxy at `proxyUrl`, in a child
   * ({@link inProxiedChild}). Returns the failure's classification, or `"ok"` when the call succeeds. The child exits
   * `settleMs` after the call ended, so a later CONNECT would reach the proxy before the caller counts them.
   */
  async function throughProxy(
    proxyUrl: string,
    target: string,
    method: "GET" | "POST",
    timeoutMs: number,
    settleMs = 300,
  ): Promise<unknown> {
    const body = method === "POST" ? `, body: "{}"` : "";
    return inProxiedChild(
      proxyUrl,
      `let result = "ok";
      try {
        await fetchTransport({ method: "${method}", url: "https://${target}/v1.1/offers/o", headers: { host: "127.0.0.1", "x-api-key": "k" }${body} }, { timeoutMs: ${timeoutMs} });
      } catch (e) {
        result = { ...classify(e), marked: isSent(e) };
      }
      await new Promise((done) => setTimeout(done, ${settleMs}));
      console.log("RESULT " + JSON.stringify(result));`,
    );
  }

  it("uses native fetch: with NODE_USE_ENV_PROXY it goes through HTTPS_PROXY, and a proxy refusal is never sent", async () => {
    const proxy = await refusingProxy(403);
    // A loopback target (the net guard refuses any other): direct, it would be ECONNREFUSED, not the proxy's 403.
    const target = `127.0.0.1:${await closedPort()}`;
    // What this transport adds: the request goes to the proxy, unmarked, so the refusal classifies as never sent.
    expect(await throughProxy(proxy.url, target, "GET", 5000)).toMatchObject({
      code: "EPROXY",
      sent: false,
      proxyStatus: 403,
      marked: false,
    });
    expect(proxy.connects.map((c) => [c.target, c.headers["x-api-key"]])).toEqual([[target, undefined]]);
  }, 20_000);

  it("canary: one CONNECT per call through a proxy that closes it, as Java; requestMayHaveBeenProcessed false", async () => {
    // Observable results only, whatever the bundled undici does with that CONNECT (the undici in Node 24 reconnects
    // without end unless the transport's listener re-codes its error; undici 7.30.5 and 8.6.0 fail the request at
    // once): if the SDK's calls reconnected again, the CONNECT count would grow past one per call.
    const proxy = await refusingProxy("close");
    const sdk = `127.0.0.1:${await closedPort()}`; // the proxy never connects to it
    const calls = await inProxiedChild(
      proxy.url,
      `const calls = [];
      for (const method of ["GET", "POST"]) {
        const body = method === "POST" ? "{}" : undefined;
        await send(fetchTransport, { method, url: "https://${sdk}/v1.1/offers/o", headers: { host: "127.0.0.1" }, body }, 3000).then(
          () => calls.push("ok"),
          (e) => calls.push({ name: e.name, code: e.code, transient: e.transient, requestMayHaveBeenProcessed: e.requestMayHaveBeenProcessed }),
        );
      }
      await new Promise((done) => setTimeout(done, 300));
      console.log("RESULT " + JSON.stringify(calls));`,
    );
    const never = {
      name: "LPGTransportError",
      code: "ECONNRESET",
      transient: true,
      requestMayHaveBeenProcessed: false,
    };
    expect(calls).toEqual([never, never]);
    expect(proxy.connects.map((c) => c.target)).toEqual([sdk, sdk]);
  }, 20_000);

  it("leaves the connect errors of other fetch calls through that proxy, to the SDK's origin or another, as undici raised them", async () => {
    const proxy = await refusingProxy("close");
    const sdk = `127.0.0.1:${await closedPort()}`;
    const other = "127.0.0.1:2";
    const events = (await inProxiedChild(
      proxy.url,
      `const { subscribe } = await import("node:diagnostics_channel");
      const events = []; // [origin, whose, the code undici raised, the code after the SDK's listener]
      const CHANNEL = "undici:client:connectError";
      let whose = "sdk";
      subscribe(CHANNEL, (m) => events.push([m.connectParams.protocol + "//" + m.connectParams.host, whose, m.error.code]));
      await fetchTransport({ method: "GET", url: "https://${sdk}/v1.1/offers/o", headers: { host: "127.0.0.1" } }, { timeoutMs: 3000 }).catch(() => undefined); // subscribes the SDK
      subscribe(CHANNEL, (m) => events.at(-1).push(m.error.code));
      // fetch calls of the process's own: never settled on a Node whose undici reconnects without end (until the
      // child exits); the listener must leave their errors as they are.
      whose = "own";
      fetch("https://${sdk}/x").catch(() => undefined);
      fetch("https://${other}/x").catch(() => undefined);
      // Until both have failed to connect (5 s at most, for a loaded host), not for a fixed time.
      const failed = (t) => events.some(([origin, w]) => w === "own" && origin === "https://" + t);
      for (const t0 = Date.now(); !(failed("${sdk}") && failed("${other}")) && Date.now() - t0 < 5000; )
        await new Promise((done) => setTimeout(done, 20));
      console.log("RESULT " + JSON.stringify(events));`,
    )) as [string, string, string, string?][];
    const own = events.filter(([, whose]) => whose === "own");
    for (const target of [sdk, other])
      expect(
        own.some(([origin]) => origin === `https://${target}`),
        target,
      ).toBe(true);
    for (const [, , raised, after] of own) expect(after).toBe(raised);
  }, 20_000);

  it("sends no CONNECT after a call that ended at its deadline, when the proxy closes the CONNECT later", async () => {
    const proxy = await refusingProxy("close", 1500);
    const target = `127.0.0.1:${await closedPort()}`;
    // The proxy closes 500 ms after the deadline; the child stays up 1.5 s more, so a reconnect loop would show.
    expect(await throughProxy(proxy.url, target, "GET", 1000, 1500)).toMatchObject({
      code: "ETIMEDOUT_READ",
      marked: false,
    });
    expect(proxy.connects.map((c) => c.target)).toEqual([target]);
  }, 20_000);

  it("reports a CONNECT the proxy closed (undici's UND_ERR_PRX_CONN) as a reset during connect, without a re-send", async () => {
    const closed = Object.assign(new Error("Proxy Connection failed"), { code: "UND_ERR_PRX_CONN" });
    let calls = 0;
    const e = await failure<Error & { code?: string; syscall?: string }>(
      withFetch(
        async () => {
          calls++;
          throw new TypeError("fetch failed", { cause: closed });
        },
        () => send(signed("https://lpg.example/v1.1/offers/o")),
      ),
    );
    expect([e.message, e.code, e.syscall]).toEqual([
      "The proxy closed the connection without answering the CONNECT request (no tunnel was established)",
      "ECONNRESET",
      "connect",
    ]);
    expect((e.cause as Error).cause).toBe(closed);
    expect(classify(e)).toMatchObject({ code: "ECONNRESET", transient: true, sent: false });
    expect(calls).toBe(1);
  });

  it("re-codes a failed CONNECT (UND_ERR_SOCKET) on undici's connect-error channel, only during its own fetch calls", async () => {
    const connectError = channel("undici:client:connectError");
    const report = (code: string) => {
      const error = { code };
      connectError.publish({ connectParams: { protocol: "https:", host: "lpg.example" }, error });
      return error.code;
    };
    // undici publishes synchronously in the context of the request that started the connection: a fetch stand-in
    // that publishes, as undici would for this call.
    const seen: string[] = [];
    await withFetch(
      async () => {
        seen.push(report("UND_ERR_SOCKET"), report("ECONNRESET"), report("UND_ERR_CONNECT_TIMEOUT"));
        return new Response(null, { status: 204 });
      },
      () => send(signed("https://lpg.example/v1.1/offers/o")),
    );
    expect(connectError.hasSubscribers).toBe(true);
    expect(seen).toEqual([TUNNEL_CLOSED_CODE, "ECONNRESET", "UND_ERR_CONNECT_TIMEOUT"]);
    // The same event outside the transport's calls (another caller's request) is left as undici raised it.
    expect(report("UND_ERR_SOCKET")).toBe("UND_ERR_SOCKET");
    // A frozen error, a throwing getter or a message without the expected members does not throw (that would be an
    // uncaught exception).
    await withFetch(
      async () => {
        connectError.publish({ error: Object.freeze({ code: "UND_ERR_SOCKET" }) });
        connectError.publish({
          get error(): never {
            throw new Error("hostile");
          },
        });
        connectError.publish(null);
        return new Response(null, { status: 204 });
      },
      () => send(signed("https://lpg.example/v1.1/offers/o")),
    );
  });
});
