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
 * Lossless JSON (src/wire/json.ts): JSON text with the bytes the Java SDK sends, checked against Java-made
 * expectations (test/vectors/json.json, written by the JDK on the Java SDK classpath); numbers kept as their source
 * text; parse errors that never quote the (decrypted) text.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  isJsonObject,
  JsonNumber,
  jsonReplacer,
  parseJson,
  stringifyJson,
  syntaxCause,
  type JsonValue,
} from "../src/wire/json.js";

const V = JSON.parse(readFileSync(join(import.meta.dirname, "vectors/json.json"), "utf8")) as {
  json: { in: string; utf8Hex: string }[];
};
const show = (s: string) => JSON.stringify(s);

// The module, loaded afresh while `stub` has changed the runtime; the runtime is restored once it has loaded (the
// module keeps the JSON.parse and JSON.rawJSON it found).
const realParse = JSON.parse;
const realRawJSON = Object.getOwnPropertyDescriptor(JSON, "rawJSON")!;
async function loadWith(stub: () => void): Promise<typeof import("../src/wire/json.js")> {
  vi.resetModules();
  stub();
  try {
    return await import("../src/wire/json.js");
  } finally {
    JSON.parse = realParse;
    Object.defineProperty(JSON, "rawJSON", realRawJSON);
  }
}

describe("stringifyJson writes the bytes the Java SDK sends (Jackson, then getBytes(UTF_8))", () => {
  it.each(V.json.map((v) => [show(v.in), v] as const))("%s", (_, v) => {
    expect(Buffer.from(stringifyJson({ k: v.in }), "utf8").toString("hex")).toBe(v.utf8Hex);
  });
});

describe("lossless JSON numbers", () => {
  it.each([
    '{"id":9007199254740993,"big":-9223372036854775809,"amount":20000.00}',
    '{"tiny":1E-400,"huge":1e+400,"negZero":-0,"exp":1.50E+2}',
    "[0.1,0.30000000000000004,123456789012345678901234567890.12]",
    '{"nested":{"list":[1,{"x":2.0}],"s":"9007199254740993","t":true,"f":false,"n":null}}',
  ])("parse then write keeps every number's source text: %s", (text) => {
    expect(stringifyJson(parseJson(text))).toBe(text);
  });

  it("numbers are JsonNumbers holding their text; other values are plain JSON values", () => {
    const v = parseJson('{"n":1.10,"s":"1.10","a":[2]}') as { n: JsonNumber; s: string; a: JsonNumber[] };
    expect(v.n).toBeInstanceOf(JsonNumber);
    expect(v.n.text).toBe("1.10");
    expect(String(v.n)).toBe("1.10");
    expect(v.s).toBe("1.10");
    expect(v.a[0].text).toBe("2");
  });

  it("invalid JSON throws a SyntaxError that never quotes the text, keeping V8's position", () => {
    for (const bad of ["", "{", "{'a':1}", "[1,]", "01", "NaN", '["123-45-6789",]']) {
      expect(() => parseJson(bad), bad).toThrow(SyntaxError);
      expect(() => parseJson(bad), bad).toThrow(/^JSON parse error \(source text withheld\)$/);
    }
    // No position where V8 gives none and the body is not truncated.
    for (const bad of ["[1,]", "[".repeat(100_000) + "]".repeat(100_000)]) {
      const err = (() => {
        try {
          parseJson(bad);
        } catch (x) {
          return x;
        }
      })();
      expect(err, bad.slice(0, 10)).not.toHaveProperty("position");
    }
    const e = (() => {
      try {
        parseJson('{"ssn":"123-45-6789" "x":1}');
      } catch (err) {
        return err as SyntaxError & { position?: number };
      }
    })()!;
    expect(e.position).toBe(21);
    expect(e.cause).toBeUndefined(); // the raw V8 error (which quotes the text) is not attached
    expect(String(e.stack)).not.toContain("123-45-6789");
    expect(Object.keys(e)).toEqual(["position"]);
    expect(syntaxCause(e)).toBe(e); // a caller wrapping it again keeps the position
  });

  it("a truncated body reports its end as the position", () => {
    const e = (() => {
      try {
        parseJson('{"amount":');
      } catch (err) {
        return err as SyntaxError & { position?: number };
      }
    })()!;
    expect([e.message, e.position]).toEqual(["JSON parse error (source text withheld)", 10]);
  });

  it("very deep nesting (a RangeError inside JSON.parse) is withheld too", () => {
    expect(() => parseJson("[".repeat(100_000) + "]".repeat(100_000))).toThrow(
      /^JSON parse error \(source text withheld\)$/,
    );
  });

  it("an error that is not a SyntaxError or RangeError is a fault, not bad JSON: rethrown unchanged", async () => {
    const fault = new TypeError("fault");
    // Reloaded with a JSON.parse that honours the load-time check and then fails as a programming error would.
    const mod = await loadWith(() => {
      JSON.parse = ((text: string, reviver?: (this: unknown, k: string, v: unknown, c?: unknown) => unknown) => {
        if (text === "1") return realParse(text, reviver as never);
        throw fault;
      }) as typeof JSON.parse;
    });
    let thrown: unknown;
    try {
      mod.parseJson("{}");
    } catch (x) {
      thrown = x;
    }
    expect(thrown).toBe(fault);
  });

  it("a __proto__ key is an own member: Object.prototype is untouched and the key is written back", () => {
    const text = '{"__proto__":{"a":1},"b":2}';
    const v = parseJson(text) as Record<string, JsonValue>;
    expect(Object.hasOwn(v, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(v)).toBe(Object.prototype);
    expect(({} as { a?: unknown }).a).toBeUndefined();
    expect(stringifyJson(v)).toBe(text);
  });

  it("a plain JSON.stringify of parsed JSON writes every number exactly", () => {
    const text = '{"id":9007199254740993,"amount":20000.00,"list":[1E+400]}';
    expect(JSON.stringify(parseJson(text))).toBe(text);
  });

  it("instanceof JsonNumber accepts one branded by another copy of the package, nothing else", () => {
    const brand = Symbol.for("@amazon/amazon-lpg-api-sdk-js/JsonNumber");
    const methods = { toJSON: () => "5", toString: () => "5" };
    const foreign = { text: "5", [brand]: true, ...methods };
    expect(foreign).toBeInstanceOf(JsonNumber);
    for (const other of [
      null,
      undefined,
      5,
      "5",
      { text: "5", ...methods },
      { text: 5, [brand]: true, ...methods },
      { text: "true", [brand]: true, ...methods },
      { text: '"x"', [brand]: true, ...methods },
      { text: "5", [brand]: "yes", ...methods },
    ]) {
      expect(other instanceof JsonNumber).toBe(false);
    }
  });

  it("instanceof JsonNumber needs the methods a JsonNumber has, so a narrowed value can call them", () => {
    const brand = Symbol.for("@amazon/amazon-lpg-api-sdk-js/JsonNumber");
    const noToJson = { text: "5", [brand]: true };
    const noToString = Object.assign(Object.create(null) as object, { text: "5", [brand]: true, toJSON: () => "5" });
    const notFunctions = { text: "5", [brand]: true, toJSON: "5", toString: () => "5" };
    for (const v of [noToJson, noToString, notFunctions]) expect(v instanceof JsonNumber).toBe(false);
  });

  it("a branded look-alike without JsonNumber's toJSON is a JSON object to isJsonObject and to the writer, never raw text", () => {
    const lookAlike = {
      text: "5",
      [Symbol.for("@amazon/amazon-lpg-api-sdk-js/JsonNumber")]: true,
    } as unknown as JsonValue;
    expect(isJsonObject(lookAlike)).toBe(true);
    expect(stringifyJson({ v: lookAlike })).toBe('{"v":{"text":"5"}}');
  });

  it("object keys get the same Java escapes as values", () => {
    expect(stringifyJson({ "a\u0001": new JsonNumber("1"), "b\ud800": "x" })).toBe('{"a\\u0001":1,"b?":"x"}');
  });

  it("a JsonNumber made without the constructor cannot write raw text", () => {
    const forged = Object.assign(Object.create(JsonNumber.prototype) as object, { text: "true" });
    expect(() => JSON.stringify({ v: forged })).toThrow(new TypeError("Not a JSON number"));
  });

  it("a JsonNumber is immutable", () => {
    const n = new JsonNumber("1.50");
    expect(Object.isFrozen(n)).toBe(true);
    expect(() => {
      (n as { text: string }).text = "true";
    }).toThrow(TypeError);
    expect(stringifyJson({ n })).toBe('{"n":1.50}');
  });

  it("JsonNumber refuses text that is not JSON number syntax", () => {
    for (const ok of ["0", "-0", "1.50", "1e+400", "-12.5E-3"]) expect(new JsonNumber(ok).text).toBe(ok);
    for (const bad of [
      "",
      "abc",
      "true",
      "null",
      '"1"',
      "01",
      "+1",
      ".5",
      "1.",
      "NaN",
      " 1",
      "1 ",
      "1\n",
      "1e",
      "1E+",
      "1e-",
      5 as unknown as string,
    ]) {
      expect(() => new JsonNumber(bad), String(bad)).toThrow(new TypeError("Not a JSON number"));
    }
  });

  it("stringifyJson also writes a bigint as an exact number", () => {
    expect(stringifyJson({ v: 2n ** 64n } as unknown as JsonValue)).toBe('{"v":18446744073709551616}');
  });

  it("jsonReplacer writes bigints and JsonNumbers as exact JSON numbers", () => {
    const model = { version: 2n ** 64n, amount: new JsonNumber("1.50"), name: "x", when: new Date(0) };
    expect(JSON.stringify(model, jsonReplacer)).toBe(
      '{"version":18446744073709551616,"amount":1.50,"name":"x","when":"1970-01-01T00:00:00.000Z"}',
    );
  });
});

describe("runtime check at load: JSON.rawJSON and JSON.parse source text access", () => {
  const message = "The LPG SDK needs JSON.rawJSON and JSON.parse source text access (Node.js 24.5 or later)";

  it("loading without JSON.rawJSON throws a clear error", async () => {
    await expect(loadWith(() => delete (JSON as { rawJSON?: unknown }).rawJSON)).rejects.toThrow(new Error(message));
  });

  it("loading where the reviver gets no source text throws a clear error", async () => {
    await expect(
      loadWith(() => {
        JSON.parse = ((text: string, reviver?: (this: unknown, k: string, v: unknown) => unknown) =>
          realParse(text, reviver && ((k, v) => reviver.call(undefined, k, v)))) as typeof JSON.parse;
      }),
    ).rejects.toThrow(new Error(message));
  });

  it("this runtime has both: the module loads and parses numbers losslessly", async () => {
    const mod = await loadWith(() => {});
    expect(mod.stringifyJson(mod.parseJson('{"n":9007199254740993}'))).toBe('{"n":9007199254740993}');
  });
});

describe("isJsonObject", () => {
  it.each<[string, JsonValue | undefined, boolean]>([
    ["object", { a: null }, true],
    ["empty object", {}, true],
    ["array", [], false],
    ["null", null, false],
    ["undefined", undefined, false],
    ["string", "{}", false],
    ["boolean", true, false],
    ["JsonNumber", new JsonNumber("1"), false],
  ])("%s -> %s", (_, value, expected) => {
    expect(isJsonObject(value)).toBe(expected);
  });
});

describe("syntaxCause: a JSON error without the (decrypted) source text", () => {
  const caught = (text: string): unknown => {
    try {
      JSON.parse(text);
    } catch (e) {
      return e;
    }
    throw new Error("expected a SyntaxError");
  };

  it("keeps the position, drops the message", () => {
    const original = caught('{"ssn":"123-45-6789" "x":1}');
    expect(String((original as Error).message)).toContain("position 21");
    const e = syntaxCause(original);
    expect(e).toBeInstanceOf(SyntaxError);
    expect(e.message).toBe("JSON parse error (source text withheld)");
    expect(e.message).not.toContain("123-45-6789");
    expect(e.position).toBe(21);
  });

  it("drops a message that quotes the source text, and never reads a position out of it", () => {
    const original = caught('["123-45-6789",]');
    expect(String((original as Error).message)).toContain("123-45-6789");
    expect(syntaxCause(original).message).not.toContain("123-45-6789");
    const forged = caught('["position 99",]');
    expect(String((forged as Error).message)).toContain("position 99");
    expect(syntaxCause(forged)).not.toHaveProperty("position");
  });

  it("reads only a trailing V8 position clause (the anchors), never one inside quoted text", () => {
    for (const message of [
      'Unexpected token, "x in JSON at position 5" is not valid JSON',
      "Bad thing in JSON at position 5 (line 1 column 6) and more",
      "in JSON at position 5",
    ]) {
      expect(syntaxCause(new SyntaxError(message)), message).not.toHaveProperty("position");
    }
    expect(syntaxCause(new SyntaxError("Bad thing in JSON at position 5")).position).toBe(5);
  });

  it("reads the position of an 'after JSON' error too", () => {
    expect(syntaxCause(caught('{"a":1}x')).position).toBe(7);
  });

  it.each([
    ["a message without a position", caught('["123-45-6789",]')],
    ["a RangeError (deep nesting)", new RangeError("Maximum call stack size exceeded")],
  ])("%s: no position", (_, input) => {
    const e = syntaxCause(input);
    expect(e.message).toBe("JSON parse error (source text withheld)");
    expect(e).not.toHaveProperty("position");
  });

  it.each([
    ["a TypeError", new TypeError("fault")],
    ["a non-error", "boom"],
    ["undefined", undefined],
  ])("%s is a fault, not bad JSON: rethrown as it is", (_, input) => {
    let thrown: unknown = "nothing thrown";
    try {
      syntaxCause(input);
    } catch (x) {
      thrown = x;
    }
    expect(thrown).toBe(input);
  });
});

describe("JsonNumbers across the real ESM and CommonJS builds (npm test builds dist/ first)", () => {
  const root = join(import.meta.dirname, "..");
  type Mod = typeof import("../src/wire/json.js");

  it.each([
    ["CommonJS", async () => createRequire(import.meta.url)(join(root, "dist/cjs/wire/json.js")) as Mod],
    ["ESM", async () => (await import(pathToFileURL(join(root, "dist/esm/wire/json.js")).href)) as Mod],
  ])("%s build: parsed in one copy, written by the other", async (_, load) => {
    const other = await load();
    expect(other.JsonNumber).not.toBe(JsonNumber);
    const theirs = other.parseJson('{"id":9007199254740993}') as { id: JsonNumber };
    expect(theirs.id).toBeInstanceOf(JsonNumber);
    expect(isJsonObject(theirs)).toBe(true);
    expect(other.isJsonObject(parseJson('{"n":1}'))).toBe(true);
    expect(other.isJsonObject(new JsonNumber("1") as never)).toBe(false);
    expect(stringifyJson(theirs)).toBe('{"id":9007199254740993}');
    expect(other.stringifyJson(parseJson('{"a":20000.00}'))).toBe('{"a":20000.00}');
  });
});
