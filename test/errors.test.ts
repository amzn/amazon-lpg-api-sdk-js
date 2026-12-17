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
 * The error classes (src/errors/errors.ts): the LPGError base (branding, cross-copy instanceof) and the response
 * metadata attached to an error (the response itself and Retry-After: test/response.test.ts); the HTTP error classes
 * (one per status family, mirroring the Java exception tree where Java has a class) and LPG's `illegalArguments`; the
 * transport, credentials, invalid-response and security errors, the Java message strings and errorForStatus (its
 * redaction is in test/redact.test.ts). Java expectations (test/vectors/errors.json): the exception and message the
 * Java client throws for each LPG error status, and the message strings the Java SDK's tests pin.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import {
  errorForStatus,
  LPGClientError,
  LPGConflictError,
  LPGCredentialsError,
  LPGEncryptionError,
  LPGError,
  type LPGErrorKind,
  LPGForbiddenError,
  LPGInvalidRequestError,
  LPGInvalidResponseError,
  LPGKeyError,
  LPGNotFoundError,
  LPGPreconditionFailedError,
  LPGRequestError,
  LPGSecurityError,
  LPGServerError,
  LPGServiceError,
  LPGServiceUnavailableError,
  LPGSignatureError,
  LPGThrottledRequestError,
  LPGTransportError,
  LPGUnauthorizedError,
  LPGUnknownError,
  Messages,
  registerErrorClasses,
  withResponse,
} from "../src/errors/errors.js";
import { httpResponse, type LPGHttpResponse } from "../src/http/response.js";

const BRAND = Symbol.for("@amazon/amazon-lpg-api-sdk-js/LPGError");
/**
 * What an error from another copy of the package looks like: an Error with LPGError's members and the brand (the
 * names of its class and its registered bases, nearest first).
 */
const foreignError = (brand: unknown, members: object = { kind: "Unknown", transient: false }) =>
  Object.assign(new Error("x"), members, { [BRAND]: brand });

/** Test subclasses of the abstract LPGError (not registered: their brand is the nearest registered base, LPGError). */
class TestError extends LPGError {
  readonly kind: LPGErrorKind = "Unknown";
}
/** Stands in for an error with a status of its own (as LPGCredentialsError has AWS STS's): a plain field on purpose. */
class StatusError extends LPGError {
  readonly kind: LPGErrorKind = "Unknown";
  override readonly status: number | undefined = 418;
}

/** The package's own builds, loaded as another copy of the module (npm test builds dist/ first). */
type Mod = typeof import("../src/errors/errors.js");
const root = join(import.meta.dirname, "..");
const BUILDS: [string, () => Promise<Mod>][] = [
  ["CommonJS", async () => createRequire(import.meta.url)(join(root, "dist/cjs/errors/errors.js")) as Mod],
  ["ESM", async () => (await import(pathToFileURL(join(root, "dist/esm/errors/errors.js")).href)) as Mod],
];

const response = (headers: Record<string, string> = {}, status = 503) =>
  httpResponse(status, "Service Unavailable", headers, '{"message":"x"}');

interface Vectors {
  status: { status: number; body: string; javaClass: string; javaMessage: string }[];
  messages: Record<string, string>;
}
const V = JSON.parse(readFileSync(join(import.meta.dirname, "vectors/errors.json"), "utf8")) as Vectors;

describe("LPGError", () => {
  it("has a literal name, is not transient, and keeps message and cause", () => {
    const cause = new Error("root");
    const e = new TestError("boom", { cause });
    expect([e.name, e.message, e.cause, e.transient, e.kind]).toEqual(["LPGError", "boom", cause, false, "Unknown"]);
    expect(e).toBeInstanceOf(Error);
    expect([e.status, e.statusText, e.headers, e.requestId, e.errorType, e.retryAfter]).toEqual(
      Array(6).fill(undefined),
    );
  });

  it("carries a non-enumerable brand naming the nearest registered class", () => {
    const e = new TestError("x");
    expect(Object.getOwnPropertyDescriptor(e, BRAND)).toEqual({
      value: ["LPGError"],
      writable: false,
      enumerable: false,
      configurable: false,
    });
    expect(Object.isFrozen((e as unknown as Record<symbol, unknown>)[BRAND])).toBe(true);
    expect(Object.getOwnPropertySymbols(e)).toEqual([BRAND]);
    // Only a foreign newTarget leaves the class tree.
    expect(() => Reflect.construct(TestError, ["x"], class Foreign {})).toThrow(
      new TypeError("Not an SDK error class"),
    );
  });

  it("with a response: the response is the cause (unless one is given) and its metadata is attached", () => {
    const r = response({
      "X-Amzn-RequestId": "req-1",
      "x-amzn-errortype": "ServiceUnavailableException",
      "Retry-After": "7",
      "x-amz-apigw-id": "gw",
    });
    const e = new TestError("x", { response: r });
    expect(e.cause).toBe(r);
    expect([e.status, e.statusText, e.requestId, e.errorType, e.retryAfter]).toEqual([
      503,
      "Service Unavailable",
      "req-1",
      "ServiceUnavailableException",
      7,
    ]);
    expect(e.headers).toBe(r.headers);
    const cause = new Error("root");
    expect(new TestError("x", { cause, response: r }).cause).toBe(cause);
  });

  it("the headers are not enumerable, like the body: a logged error shows its status and request ID, not the headers", () => {
    const r = response({ "x-amzn-requestid": "req-1", "x-proxy-secret": "p-secret" }, 403);
    const e = new TestError("x", { response: r });
    expect(e.headers).toEqual({ "x-amzn-requestid": "req-1", "x-proxy-secret": "p-secret" });
    expect(Object.getOwnPropertyDescriptor(e, "headers")).toMatchObject({
      enumerable: false,
      writable: false,
      configurable: false,
    });
    expect(Object.keys(e)).not.toContain("headers");
    const logged = inspect(e, { depth: Infinity });
    expect(logged).not.toContain("p-secret");
    expect(logged).toContain("status: 403");
    expect(logged).toContain("requestId: 'req-1'");
    expect(JSON.stringify(e)).not.toContain("p-secret");
  });

  it("refuses a status that is not a three-digit integer (TypeError), so an error never holds a bogus status", () => {
    const hand = (status: unknown) => ({ status, statusText: "", headers: {}, body: "" }) as unknown as LPGHttpResponse;
    for (const status of ["503", undefined, null, NaN, 99, 1000, 503.5]) {
      expect(() => new TestError("x", { response: hand(status) }), String(status)).toThrow(TypeError);
      expect(() => withResponse(new TestError("x"), hand(status)), String(status)).toThrow(TypeError);
      if (status !== undefined)
        expect(() => new LPGUnknownError("x", status as number), String(status)).toThrow(TypeError);
    }
    expect([
      new TestError("x", { response: hand(100) }).status,
      new TestError("x", { response: hand(999) }).status,
    ]).toEqual([100, 999]);
    expect([new LPGUnknownError("x", 418).status, new LPGUnknownError("x").status]).toEqual([418, undefined]);
    // A status the server may send but that is not defined is an unknown error, as before.
    expect(errorForStatus(600, "", "b")).toMatchObject({ name: "LPGUnknownError", message: "600\nb", status: 600 });
  });

  describe("instanceof", () => {
    it("is true for own instances and false for other values", () => {
      expect(new TestError("x") instanceof LPGError).toBe(true);
      for (const v of [null, undefined, "LPGError", 1, new Error("x"), {}, () => 0])
        expect(v instanceof LPGError).toBe(false);
    });

    it("accepts an error whose brand names a known class, and nothing else", () => {
      expect(foreignError(["LPGError"]) instanceof LPGError).toBe(true);
      // A newer copy's class this copy does not know still counts as its nearest known base.
      expect(foreignError(["LPGNewerError", "LPGError"]) instanceof LPGError).toBe(true);
      for (const brand of [
        "LPGError",
        ["LPGNoSuchError"],
        [],
        [1, true, null],
        { 0: "LPGError", length: 1 },
        [{ toString: () => "LPGError" }],
      ]) {
        expect(foreignError(brand) instanceof LPGError, JSON.stringify(brand)).toBe(false);
      }
      // Only the first 8 names are read.
      expect(foreignError([...Array(8).fill("LPGNoSuchError"), "LPGError"]) instanceof LPGError).toBe(false);
      // The same brand under another package's namespace is not ours.
      const otherNamespace = Symbol.for("@example/other-sdk/LPGError");
      expect(
        Object.assign(new Error("x"), { kind: "Unknown", transient: false, [otherNamespace]: ["LPGError"] }) instanceof
          LPGError,
      ).toBe(false);
    });

    it("needs a real Error with LPGError's kind and transient, so a narrowed value has them", () => {
      expect(
        { [BRAND]: ["LPGError"], kind: "Unknown", transient: false, message: "x", name: "LPGError" } instanceof
          LPGError,
      ).toBe(false);
      expect(foreignError(["LPGError"], { transient: false }) instanceof LPGError).toBe(false);
      expect(foreignError(["LPGError"], { kind: 1, transient: false }) instanceof LPGError).toBe(false);
      expect(foreignError(["LPGError"], { kind: "Unknown" }) instanceof LPGError).toBe(false);
      expect(foreignError(["LPGError"], { kind: "Unknown", transient: "no" }) instanceof LPGError).toBe(false);
    });

    it("registering a name or a class twice throws, and registers nothing", () => {
      class Fresh extends LPGError {
        readonly kind: LPGErrorKind = "Unknown";
      }
      expect(() => registerErrorClasses([[Fresh, "LPGForbiddenError"]])).toThrow(
        new Error("SDK error class name registered twice: LPGForbiddenError"),
      );
      expect(() => registerErrorClasses([[LPGForbiddenError, "LPGFreshError"]])).toThrow(
        new Error("SDK error class registered twice: as LPGForbiddenError and as LPGFreshError"),
      );
      expect(() =>
        registerErrorClasses([
          [Fresh, "LPGFreshError"],
          [Fresh, "LPGFreshError2"],
        ]),
      ).toThrow(new Error("SDK error class registered twice: as LPGFreshError and as LPGFreshError2"));
      // Any iterable is read once, before anything is registered.
      const rows = function* () {
        yield [Fresh, "LPGFreshError"] as const;
        yield [Fresh, "LPGFreshError2"] as const;
      };
      expect(() => registerErrorClasses(rows())).toThrow(
        new Error("SDK error class registered twice: as LPGFreshError and as LPGFreshError2"),
      );
      expect(() =>
        registerErrorClasses([
          [Fresh, "LPGFreshError"],
          [TestError, "LPGFreshError"],
        ]),
      ).toThrow(new Error("SDK error class name registered twice: LPGFreshError"));
      // Nothing was registered: the first class keeps its name, and the fresh name stays unknown.
      expect(foreignError(["LPGForbiddenError"]) instanceof LPGForbiddenError).toBe(true);
      expect(foreignError(["LPGFreshError"]) instanceof LPGError).toBe(false);
      expect((new Fresh("x") as unknown as Record<symbol, string[]>)[BRAND]).toEqual(["LPGError"]);
    });

    it("a brand naming a base class does not satisfy a subclass", () => {
      expect(foreignError(["LPGError"]) instanceof TestError).toBe(false);
      expect(new StatusError("x") instanceof TestError).toBe(false);
    });

    it.each(BUILDS)(
      "works across the real %s build in both directions (npm test builds dist/ first)",
      async (_, load) => {
        const other = await load();
        expect(other.LPGError).not.toBe(LPGError);
        class OtherError extends other.LPGError {
          readonly kind: LPGErrorKind = "Unknown";
        }
        expect(new OtherError("x") instanceof LPGError).toBe(true);
        expect(new TestError("x") instanceof other.LPGError).toBe(true);
        expect(other.withResponse(new TestError("x"), response()).status).toBe(503);
      },
    );
  });
});

describe("withResponse", () => {
  it("an error built from a response does not print the body when logged (util.inspect, JSON.stringify)", () => {
    const e = new TestError("x", { response: httpResponse(403, "Forbidden", {}, "secret body") });
    expect(inspect(e, { depth: Infinity })).not.toContain("secret");
    expect(JSON.stringify(e)).not.toContain("secret");
  });

  it("measures an HTTP-date Retry-After against the response's own Date", () => {
    const h = { date: "Wed, 21 Oct 2015 07:28:00 GMT", "retry-after": "Wed, 21 Oct 2015 07:28:30 GMT" };
    expect(withResponse(new TestError("x"), response(h)).retryAfter).toBe(30);
  });

  it("normalises a hand-built response as the SDK builds it", () => {
    for (const hand of [
      { status: 429, statusText: "", headers: { "Retry-After": "5", "X-Amzn-RequestId": "r" }, body: "secret" },
      Object.freeze({
        status: 429,
        statusText: "",
        headers: { "Retry-After": "5", "X-Amzn-RequestId": "r" },
        body: "secret",
      }),
    ]) {
      const e = withResponse(new TestError("x"), hand);
      expect([e.status, e.retryAfter, e.requestId]).toEqual([429, 5, "r"]);
      expect(Object.isFrozen(e.cause) && Object.keys(e.cause as object)).toEqual(["status", "statusText"]);
    }
  });

  it("passes a branded error from a copy without attachResponse through", () => {
    const foreign = foreignError(["LPGError"]);
    expect(withResponse(foreign, response())).toBe(foreign);
    expect(foreign).not.toHaveProperty("status");
  });

  it("leaves a credentials error alone (no LPG request was sent)", () => {
    class Credentials extends LPGError {
      readonly kind: LPGErrorKind = "Credentials";
    }
    const e = withResponse(new Credentials("x"), response({ "x-amzn-requestid": "req" }));
    expect([e.status, e.requestId, e.cause]).toEqual([undefined, undefined, undefined]);
  });

  it("passes non-SDK errors and values through untouched", () => {
    const plain = new Error("x");
    expect(withResponse(plain, response())).toBe(plain);
    expect(plain).not.toHaveProperty("status");
    expect(withResponse("text", response())).toBe("text");
  });

  it("attaches only the first response, and leaves an error with a status of its own as it is", () => {
    const first = response({ "x-amzn-requestid": "req-1" }, 502);
    const e = withResponse(new TestError("x"), first);
    withResponse(e, response({ "x-amzn-requestid": "later" }, 500));
    expect([e.status, e.requestId]).toEqual([502, "req-1"]);
    expect(e.cause).toBe(first);
    expect(e.headers).toBe(first.headers);
    const own = withResponse(new StatusError("x"), response({ "x-amzn-requestid": "req" }));
    expect([own.status, own.statusText, own.headers, own.requestId, own.retryAfter, own.cause]).toEqual([
      418,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("requestId is x-amzn-requestid only; an existing cause is kept", () => {
    const cause = new Error("root");
    const e = withResponse(
      new TestError("x", { cause }),
      response({ "x-amz-apigw-id": "gw", "x-amzn-requestid": "req" }),
    );
    expect([e.requestId, e.cause]).toEqual(["req", cause]);
    expect(withResponse(new TestError("x"), response({ "x-amz-apigw-id": "gw" })).requestId).toBeUndefined();
    expect(Object.getOwnPropertyDescriptor(withResponse(new TestError("x"), response()), "cause")).toMatchObject({
      writable: true,
      enumerable: false,
    });
  });
});

type Concrete = new (...args: ConstructorParameters<typeof LPGInvalidRequestError>) => LPGRequestError;

/**
 * class, name, the status it stands for, kind, transient, and its base (LPGClientError, LPGServerError, or neither).
 * The trailing comment is the exception Java throws for that status.
 */
const CLASSES: [
  Concrete,
  string,
  number,
  LPGErrorKind,
  boolean,
  typeof LPGClientError | typeof LPGServerError | undefined,
][] = [
  [LPGInvalidRequestError, "LPGInvalidRequestError", 400, "InvalidRequest", false, LPGClientError], // Java: LPGInvalidRequestException
  [LPGUnauthorizedError, "LPGUnauthorizedError", 401, "Unauthorized", false, LPGClientError], // Java: LPGUnknownErrorException
  [LPGForbiddenError, "LPGForbiddenError", 403, "Forbidden", false, LPGClientError], // Java: LPGForbiddenException
  [LPGNotFoundError, "LPGNotFoundError", 404, "NotFound", false, LPGClientError], // Java: LPGInvalidRequestException
  [LPGConflictError, "LPGConflictError", 409, "Conflict", false, LPGClientError], // Java: LPGUnknownErrorException
  [LPGPreconditionFailedError, "LPGPreconditionFailedError", 412, "PreconditionFailed", false, LPGClientError], // Java: LPGUnknownErrorException
  [LPGThrottledRequestError, "LPGThrottledRequestError", 429, "Throttled", true, LPGClientError], // Java: LPGThrottledRequestException
  [LPGServiceError, "LPGServiceError", 500, "ServiceError", false, LPGServerError], // Java: LPGNonTransientServiceException
  [LPGServiceUnavailableError, "LPGServiceUnavailableError", 503, "ServiceUnavailable", true, LPGServerError], // Java: LPGUnknownErrorException (502: LPGTransientServiceException)
  [LPGUnknownError, "LPGUnknownError", 418, "Unknown", false, undefined], // Java: LPGUnknownErrorException
];

describe("HTTP error classes", () => {
  it.each(CLASSES.map((c) => [c[1], c] as const))(
    "%s: name, kind, transient, family, brand",
    (_, [C, name, status, kind, transient, family]) => {
      const e = new C("msg", status, "body");
      expect([e.name, e.kind, e.transient, e.status, e.message]).toEqual([name, kind, transient, status, "msg"]);
      for (const base of [LPGError, LPGRequestError]) expect(e).toBeInstanceOf(base);
      expect(e instanceof LPGClientError).toBe(family === LPGClientError);
      expect(e instanceof LPGServerError).toBe(family === LPGServerError);
      const names = (e as unknown as Record<symbol, string[]>)[BRAND]!;
      expect([names[0], names.at(-1)]).toEqual([name, "LPGError"]);
      for (const [Other, otherName] of CLASSES) {
        if (Other !== C && !(name === "LPGNotFoundError" && Other === LPGInvalidRequestError))
          expect(e instanceof Other, otherName).toBe(false);
      }
    },
  );

  it("404 is an LPGInvalidRequestError (Java reports it as LPGInvalidRequestException); 400 is not a NotFound", () => {
    expect(new LPGNotFoundError("x", 404)).toBeInstanceOf(LPGInvalidRequestError);
    expect(new LPGInvalidRequestError("x", 400)).not.toBeInstanceOf(LPGNotFoundError);
  });

  it("the abstract bases have their own literal names, which are also their brands", () => {
    // Unregistered subclasses without a name of their own: they report the nearest base's name and brand.
    class Request extends LPGRequestError {
      readonly kind: LPGErrorKind = "Unknown";
    }
    class Client extends LPGClientError {
      readonly kind: LPGErrorKind = "Unknown";
    }
    class Server extends LPGServerError {
      readonly kind: LPGErrorKind = "Unknown";
    }
    for (const [e, name] of [
      [new Request("x"), "LPGRequestError"],
      [new Client("x"), "LPGClientError"],
      [new Server("x"), "LPGServerError"],
    ] as const) {
      expect([e.name, (e as unknown as Record<symbol, string[]>)[BRAND]![0]]).toEqual([name, name]);
    }
  });

  it("a local refusal has no status, body or illegalArguments", () => {
    const e = new LPGInvalidRequestError("Invalid resource ID");
    expect([e.status, e.body, e.illegalArguments, e.headers, e.cause]).toEqual(Array(5).fill(undefined));
  });

  it("keeps the response passed in options; status and body are the response's, else the arguments", () => {
    const r = httpResponse(
      429,
      "Too Many Requests",
      { "Retry-After": "2", "x-amzn-requestid": "req-1" },
      '{"illegalArguments":["a"]}',
    );
    const e = new LPGThrottledRequestError("429 Too Many Requests", 429, r.body, { response: r });
    // illegalArguments only on a 400 (below).
    expect([e.status, e.body, e.illegalArguments, e.retryAfter, e.requestId, e.cause]).toEqual([
      429,
      r.body,
      undefined,
      2,
      "req-1",
      r,
    ]);
    const fromResponse = new LPGUnknownError("unusable", undefined, undefined, { response: r });
    expect([fromResponse.status, fromResponse.body, fromResponse.illegalArguments, fromResponse.requestId]).toEqual([
      429,
      r.body,
      undefined,
      "req-1",
    ]);
    const r400 = httpResponse(400, "Bad Request", {}, '{"illegalArguments":["a"]}');
    expect(new LPGUnknownError("unusable", undefined, undefined, { response: r400 }).illegalArguments).toEqual(["a"]);
    // Arguments that disagree with the response lose: the members never mix two sources.
    const mixed = new LPGUnknownError("x", 418, "other", { response: r });
    expect([mixed.status, mixed.body]).toEqual([429, r.body]);
    expect(new LPGUnknownError("x", 418, "b")).toMatchObject({ status: 418, body: "b" });
    // A request error built without a status takes one from a later response; its body stays the one it was built with.
    const later = withResponse(new LPGUnknownError("unusable"), r);
    expect([later.status, later.requestId, later.body]).toEqual([429, "req-1", undefined]);
    // One built with a status (no response) keeps it: withResponse leaves it as it is.
    expect(withResponse(new LPGThrottledRequestError("x", 429), r).requestId).toBeUndefined();
  });
});

describe("body and illegalArguments", () => {
  it("the body is kept as received but is not enumerable, so logs and JSON do not print it", () => {
    const body = '{"message":"Credential=AKIDEXAMPLE/20260904"}';
    const e = new LPGForbiddenError("403 Forbidden", 403, body);
    expect(e.body).toBe(body);
    expect(Object.getOwnPropertyDescriptor(e, "body")).toEqual({
      value: body,
      writable: false,
      enumerable: false,
      configurable: false,
    });
    expect(JSON.stringify(e)).not.toContain("AKIDEXAMPLE");
    expect(Object.keys(e)).not.toContain("body");
    // Built from the response too (body on the error and on its cause): util.inspect, as console.log uses, hides both.
    const fromResponse = new LPGForbiddenError("403 Forbidden", 403, body, {
      response: httpResponse(403, "Forbidden", {}, body),
    });
    expect(inspect(fromResponse, { depth: Infinity })).not.toContain("AKIDEXAMPLE");
  });

  it.each<[string, readonly string[] | undefined]>([
    ['{"message":"bad","illegalArguments":["details.amount","offerId"]}', ["details.amount", "offerId"]],
    ['{"illegalArguments":[]}', []],
    ['{"illegalArguments":["a",1]}', undefined],
    ['{"illegalArguments":"details.amount"}', undefined],
    ['{"illegalArguments":null}', undefined],
    ['{"message":"no list"}', undefined],
    ["null", undefined],
    ['["details.amount"]', undefined],
    ["<html>502 Bad Gateway</html>", undefined],
    ["", undefined],
  ])("%s -> %j", (body, expected) => {
    const e = new LPGInvalidRequestError("400 Bad Request", 400, body);
    expect(e.illegalArguments).toEqual(expected);
    if (expected) expect(Object.isFrozen(e.illegalArguments)).toBe(true);
  });

  it("only a 400 has illegalArguments, whatever the class or the body", () => {
    const body = '{"message":"m","illegalArguments":["x-api-key:SECRET","details.amount"]}';
    for (const status of [401, 403, 404, 409, 429, 500, 503]) {
      expect(errorForStatus(status, "", body).illegalArguments, String(status)).toBeUndefined();
      expect(new LPGInvalidRequestError("x", status, body).illegalArguments, String(status)).toBeUndefined();
    }
    // On a 400 the entries are kept, with credentials redacted as in the message.
    expect(errorForStatus(400, "", body).illegalArguments).toEqual(["x-api-key:[REDACTED]", "details.amount"]);
    expect(new LPGInvalidRequestError("x", undefined, body).illegalArguments).toBeUndefined();
    for (const status of [400, 403])
      expect(inspect(errorForStatus(status, "", body), { depth: Infinity }), String(status)).not.toContain("SECRET");
    // Read when the error is built: a 400 attached later adds none.
    expect(withResponse(new LPGUnknownError("x"), httpResponse(400, "", {}, body)).illegalArguments).toBeUndefined();
  });

  it("keeps at most the first 100 entries, each cut to 256 UTF-16 code units (never inside a surrogate pair)", () => {
    const list = (v: unknown[]) =>
      new LPGInvalidRequestError("x", 400, JSON.stringify({ illegalArguments: v })).illegalArguments;
    const names = Array.from({ length: 101 }, (_, i) => `m${i}`);
    expect(list(names.slice(0, 1))).toEqual(["m0"]);
    expect(list(names.slice(0, 100))).toEqual(names.slice(0, 100));
    expect(list(names)).toEqual(names.slice(0, 100));
    expect(list(Array(100_000).fill("a"))).toHaveLength(100);
    const a256 = "a".repeat(256);
    expect(list([a256, `${a256}b`, "a".repeat(1_000_000)])).toEqual([a256, a256, a256]);
    const pair = "\u{1F600}"; // two code units
    expect(list([`${"a".repeat(255)}${pair}`])).toEqual(["a".repeat(255)]);
    expect(list([`${"a".repeat(254)}${pair}b`])).toEqual([`${"a".repeat(254)}${pair}`]);
    // Redacted, then cut: the kept text never exceeds the cap.
    expect(list([`x-api-key:${"k".repeat(300)}`, `${"a".repeat(250)}x-api-key:K`])).toEqual([
      "x-api-key:[REDACTED]",
      `${"a".repeat(250)}x-api-`,
    ]);
    // Not a string array: no list at all, not a partial one.
    expect(list([...names.slice(0, 100), 1])).toBeUndefined();
    expect(Object.isFrozen(list(names))).toBe(true);
  });
});

describe("instanceof across copies of the package", () => {
  it("a brand names the class, and matches that class and its bases only", () => {
    const foreign = foreignError([
      "LPGNotFoundError",
      "LPGInvalidRequestError",
      "LPGClientError",
      "LPGRequestError",
      "LPGError",
    ]);
    for (const C of [LPGError, LPGRequestError, LPGClientError, LPGInvalidRequestError, LPGNotFoundError])
      expect(foreign instanceof C).toBe(true);
    for (const C of [LPGServerError, LPGForbiddenError, LPGUnknownError]) expect(foreign instanceof C).toBe(false);
    expect(foreignError(["LPGServiceUnavailableError"]) instanceof LPGServerError).toBe(true);
    expect(foreignError(["LPGUnknownError"]) instanceof LPGClientError).toBe(false);
    // A newer copy's 4xx class this copy does not know counts as its nearest known base.
    const newer = foreignError(["LPGPayloadTooLargeError", "LPGClientError", "LPGRequestError", "LPGError"]);
    expect([newer instanceof LPGClientError, newer instanceof LPGError, newer instanceof LPGForbiddenError]).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("the brand lists the class and its registered bases, nearest first", () => {
    expect((new LPGNotFoundError("x", 404) as unknown as Record<symbol, unknown>)[BRAND]).toEqual([
      "LPGNotFoundError",
      "LPGInvalidRequestError",
      "LPGClientError",
      "LPGRequestError",
      "LPGError",
    ]);
    expect((new LPGUnknownError("x") as unknown as Record<symbol, unknown>)[BRAND]).toEqual([
      "LPGUnknownError",
      "LPGRequestError",
      "LPGError",
    ]);
  });

  it.each(BUILDS)("errors of the real %s build are recognised here, and ours there", async (_, load) => {
    const other = await load();
    expect(other.LPGThrottledRequestError).not.toBe(LPGThrottledRequestError);
    const theirs = new other.LPGThrottledRequestError("x", 429);
    expect([
      theirs instanceof LPGThrottledRequestError,
      theirs instanceof LPGClientError,
      theirs instanceof LPGServerError,
    ]).toEqual([true, true, false]);
    expect(new LPGNotFoundError("x", 404) instanceof other.LPGInvalidRequestError).toBe(true);
    expect(new LPGNotFoundError("x", 404) instanceof other.LPGForbiddenError).toBe(false);
  });
});

/** TS class per status: the real status is kept, 401/409/412 have their own classes, 502-504 are transient (README). */
const TS_CLASS: Record<number, [string, boolean]> = {
  400: ["LPGInvalidRequestError", false],
  401: ["LPGUnauthorizedError", false],
  403: ["LPGForbiddenError", false],
  404: ["LPGNotFoundError", false],
  409: ["LPGConflictError", false],
  412: ["LPGPreconditionFailedError", false],
  418: ["LPGUnknownError", false],
  429: ["LPGThrottledRequestError", true],
  500: ["LPGServiceError", false],
  502: ["LPGServiceUnavailableError", true],
  503: ["LPGServiceUnavailableError", true],
  504: ["LPGServiceUnavailableError", true],
  301: ["LPGUnknownError", false],
};

describe("errorForStatus", () => {
  it.each(V.status.map((r) => [r.status, r.javaClass, r] as const))(
    "%i (Java %s): Java's message without its <METHOD> <url> line",
    (_, __, r) => {
      // javaMessage is Java's message without the `<METHOD> <url>` line (see the vector file's source). Java prints the
      // phrase the recording's local HTTP server sent; TS too, and with none from the server TS uses its table's (the
      // same text here; Java would print the bare status: README "Differences from Java"). This checks a received phrase
      // is used once; "400 Custom" below checks it wins over the table.
      const sent = r.javaMessage.split("\n")[0]!.slice(String(r.status).length + 1);
      expect(errorForStatus(r.status, sent, r.body).message).toBe(r.javaMessage);
      const e = errorForStatus(r.status, "", r.body, { "x-amzn-RequestId": "req-1" });
      expect(e.message).toBe(r.javaMessage);
      expect([e.name, e.transient, e.status, e.body, e.requestId]).toEqual([
        ...TS_CLASS[r.status]!,
        r.status,
        r.body,
        "req-1",
      ]);
      expect(e.cause).toMatchObject({ status: r.status, statusText: "", body: r.body });
    },
  );

  it("covers every status in the Java table", () => {
    expect(new Set(V.status.map((r) => r.status))).toEqual(new Set(Object.keys(TS_CLASS).map(Number)));
  });

  /**
   * The TS class each Java exception maps to. For the statuses in OWN_CLASS_IN_TS, Java's catch-all
   * (LPGUnknownErrorException) becomes a class of their own here.
   */
  const JAVA_TO_TS: Record<string, abstract new (...args: never) => LPGError> = {
    LPGInvalidRequestException: LPGInvalidRequestError,
    LPGForbiddenException: LPGForbiddenError,
    LPGThrottledRequestException: LPGThrottledRequestError,
    LPGNonTransientServiceException: LPGServiceError,
    LPGTransientServiceException: LPGServiceUnavailableError,
    LPGUnknownErrorException: LPGUnknownError,
  };
  const OWN_CLASS_IN_TS = new Set([401, 409, 412, 503, 504]); // README "Differences from Java"

  it.each(V.status.map((r) => [r.status, r.javaClass, r] as const))(
    "%i: Java's %s, or this SDK's own class for the status",
    (_, javaClass, r) => {
      const e = errorForStatus(r.status, "", r.body);
      expect(JAVA_TO_TS[javaClass], javaClass).toBeDefined();
      if (OWN_CLASS_IN_TS.has(r.status))
        expect([javaClass, e instanceof LPGUnknownError]).toEqual(["LPGUnknownErrorException", false]);
      else expect(e).toBeInstanceOf(JAVA_TO_TS[javaClass]!);
    },
  );

  it("uses the received reason phrase, else a known one, else none; no body, no newline", () => {
    expect(errorForStatus(400, "Custom", "b").message).toBe("400 Custom\nb");
    expect(errorForStatus(599, "", "b")).toMatchObject({ name: "LPGUnknownError", message: "599\nb", status: 599 });
    expect(errorForStatus(405, "", "").message).toBe("405 Method Not Allowed");
    expect(errorForStatus(200, "", "{}")).toMatchObject({ name: "LPGUnknownError", message: "200\n{}" }); // no phrase table for 2xx
    expect(errorForStatus(503, "", "", { "Retry-After": "5" })).toMatchObject({
      message: "503 Service Unavailable",
      retryAfter: 5,
      transient: true,
    });
    expect(errorForStatus(400, "", "x").headers).toEqual({});
  });

  it("redacts credentials in the whole message, reason phrase included", () => {
    expect(errorForStatus(403, "x-api-key: SECRET", "").message).toBe("403 x-api-key: [REDACTED]");
  });

  it("redacts credentials in the message but keeps the body raw", () => {
    const body = '{"message":"...\\nx-amz-security-token:IQoJb3JpZ2luSECRET\\nx-api-key:partner-api-key\\n..."}';
    const e = errorForStatus(403, "Forbidden", body);
    expect(e.message).toBe(
      '403 Forbidden\n{"message":"...\\nx-amz-security-token:[REDACTED]\\nx-api-key:[REDACTED]\\n..."}',
    );
    expect(e.body).toBe(body);
    // What a partner logs: the error (with its cause, the response) and its JSON never show the raw body.
    expect(inspect(e, { depth: 5 })).not.toContain("IQoJb3JpZ2luSECRET");
    expect(JSON.stringify(e)).not.toContain("IQoJb3JpZ2luSECRET");
    expect(Object.keys(e)).not.toContain("body");
  });
});

describe("failure errors", () => {
  it("LPGTransportError: defaults (not transient, may have been processed) and options", () => {
    const cause = new Error("socket hang up");
    expect(new LPGTransportError("Request failed (h:443)")).toMatchObject({
      name: "LPGTransportError",
      kind: "Transport",
      transient: false,
      requestMayHaveBeenProcessed: true,
      code: undefined,
    });
    const e = new LPGTransportError("Request failed (h:443): ECONNREFUSED", {
      cause,
      code: "ECONNREFUSED",
      transient: true,
      requestMayHaveBeenProcessed: false,
    });
    expect([e.cause, e.code, e.transient, e.requestMayHaveBeenProcessed, e.status]).toEqual([
      cause,
      "ECONNREFUSED",
      true,
      false,
      undefined,
    ]);
  });

  it("LPGCredentialsError redacts its message too (a backstop) and never takes an LPG response", () => {
    const e = new LPGCredentialsError("STS 403: ...x-amz-security-token:IQoJSECRET\nCredential=AKID/2026 ...", 403);
    expect(e.message).toBe("STS 403: ...x-amz-security-token:[REDACTED]\nCredential=[REDACTED] ...");
    const js = new LPGCredentialsError("x", 403, {
      response: httpResponse(500, "", { "x-amzn-requestid": "lpg" }, ""),
    } as never);
    expect([js.cause, js.statusText, js.headers, js.errorType, js.retryAfter, js.status]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      403,
    ]);
    const cause = new Error("sts");
    expect(new LPGCredentialsError("x", 403, { cause }).cause).toBe(cause);
  });

  it("LPGCredentialsError: STS status, error code and request id", () => {
    expect(new LPGCredentialsError("Could not get AWS credentials")).toMatchObject({
      kind: "Credentials",
      transient: false,
      status: undefined,
      errorCode: undefined,
      requestId: undefined,
    });
    const e = new LPGCredentialsError("Could not get AWS credentials (STS 400)", 400, {
      transient: true,
      errorCode: "Throttling",
      requestId: "sts-1",
    });
    expect([e.name, e.status, e.transient, e.errorCode, e.requestId]).toEqual([
      "LPGCredentialsError",
      400,
      true,
      "Throttling",
      "sts-1",
    ]);
  });

  it("LPGInvalidResponseError keeps the response it was raised after", () => {
    const e = new LPGInvalidResponseError(Messages.FAILED_TO_PARSE_PAYLOAD, {
      response: httpResponse(200, "OK", {}, "{}"),
    });
    expect([e.name, e.kind, e.status, e.statusText]).toEqual(["LPGInvalidResponseError", "InvalidResponse", 200, "OK"]);
  });

  it.each<[string, typeof LPGEncryptionError, string]>([
    ["LPGEncryptionError", LPGEncryptionError, "Encryption"],
    ["LPGSignatureError", LPGSignatureError, "Signature"],
    ["LPGKeyError", LPGKeyError, "Key"],
  ])("%s: a security error, never transient, kid with control characters escaped", (name, C, kind) => {
    const e = new C(Messages.FAILED_TO_VERIFY, { kid: "kid\r\nforged\u2028line" });
    expect([e.name, e.kind, e.transient, e.kid]).toEqual([name, kind, false, "kid\\u000d\\u000aforged\\u2028line"]);
    expect([
      e instanceof LPGSecurityError,
      e instanceof LPGRequestError,
      (e as unknown as Record<symbol, string[]>)[BRAND]![0],
    ]).toEqual([true, false, name]);
    expect(new C("x").kid).toBeUndefined();
    // A kid from parsed JSON may be a number or null: the error is still built.
    expect([
      new C("x", { kid: 7 as unknown as string }).kid,
      new C("x", { kid: null as unknown as string }).kid,
    ]).toEqual(["7", undefined]);
    // Only a string or a number is a key ID; converting an object could throw (no prototype, a throwing toString).
    const others = [
      true,
      Symbol("k"),
      12n,
      Object.create(null),
      ["kid"],
      {
        toString: () => {
          throw new Error("boom");
        },
      },
    ];
    for (const kid of others)
      expect(new C("x", { kid: kid as unknown as string }).kid, String(typeof kid)).toBeUndefined();
  });

  it("none of them is a request error, and their brands match only their own classes", () => {
    for (const n of ["LPGTransportError", "LPGCredentialsError", "LPGInvalidResponseError", "LPGEncryptionError"]) {
      const foreign = foreignError([n, "LPGError"], {
        kind: "Unknown",
        transient: false,
        requestMayHaveBeenProcessed: true,
      });
      expect([
        foreign instanceof LPGError,
        foreign instanceof LPGRequestError,
        foreign instanceof LPGClientError,
        foreign instanceof LPGServerError,
      ]).toEqual([true, false, false, false]);
    }
    expect(foreignError(["LPGKeyError"]) instanceof LPGSecurityError).toBe(true);
    expect(foreignError(["LPGSecurityError"]) instanceof LPGKeyError).toBe(false);
    expect(foreignError(["LPGEncryptionError"]) instanceof LPGSignatureError).toBe(false);
  });

  it("another copy's LPGTransportError needs a boolean requestMayHaveBeenProcessed (missing would read as never sent)", () => {
    const base = { kind: "Transport", transient: false };
    expect(
      foreignError(["LPGTransportError"], { ...base, requestMayHaveBeenProcessed: false }) instanceof LPGTransportError,
    ).toBe(true);
    for (const v of [undefined, 0, "false"]) {
      const e = foreignError(["LPGTransportError", "LPGError"], { ...base, requestMayHaveBeenProcessed: v });
      expect(e instanceof LPGTransportError, String(v)).toBe(false);
      expect(e instanceof LPGError, String(v)).toBe(true);
    }
    expect(new LPGTransportError("x") instanceof LPGTransportError).toBe(true);
  });

  it.each(BUILDS)(
    "transport, credentials and security errors of the real %s build are recognised here, and ours there",
    async (_, load) => {
      const other = await load();
      const t = new other.LPGTransportError("x", { requestMayHaveBeenProcessed: false });
      expect([t instanceof LPGTransportError, t instanceof LPGError, t instanceof LPGRequestError]).toEqual([
        true,
        true,
        false,
      ]);
      expect([
        new other.LPGKeyError("x") instanceof LPGSecurityError,
        new other.LPGKeyError("x") instanceof LPGEncryptionError,
      ]).toEqual([true, false]);
      expect(new other.LPGCredentialsError("x") instanceof LPGCredentialsError).toBe(true);
      expect(new LPGSignatureError("x") instanceof other.LPGSecurityError).toBe(true);
    },
  );
});

describe("Messages", () => {
  it("every message is Java's exact string", () => {
    expect(new Set(Object.keys(Messages))).toEqual(new Set(Object.keys(V.messages)));
    for (const [k, v] of Object.entries(Messages)) expect(V.messages[k], k).toBe(v);
    expect(Object.isFrozen(Messages)).toBe(true);
  });
});
