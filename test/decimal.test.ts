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
 * Decimal, the exact decimal for Java BigDecimal fields. Expectations come from the JDK
 * (test/vectors/decimal.json): `java` is `new BigDecimal(in).toString()` (the wire text), `plain` is
 * `toPlainString()` (what Decimal.toString() gives; null where the scale is beyond +-1000, and toString() is the Java
 * text), `cmp` is `compareTo`, and `range` rows with `java: null` are inputs `new BigDecimal` refuses.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { Decimal, decimalWireText, javaText } from "../src/model/decimal.js";

interface Vectors {
  cases: { in: string; java: string; plain: string | null }[];
  range: { in: string; java: string | null; javaReadsBack?: boolean; plain?: string }[];
  compare: { a: string; b: string; cmp: number }[];
}
const V = JSON.parse(readFileSync(join(import.meta.dirname, "vectors/decimal.json"), "utf8")) as Vectors;
const BRAND = Symbol.for("@amazon/amazon-lpg-api-sdk-js/Decimal");
const JAVA_TEXT = Symbol.for("@amazon/amazon-lpg-api-sdk-js/Decimal.javaText");
const short = (s: string) => (s.length > 40 ? `${s.slice(0, 37)}...` : s);

describe("Java BigDecimal text", () => {
  it.each(V.cases.map((c) => [short(c.in), c] as const))("%s", (_, c) => {
    const d = Decimal.from(c.in);
    expect(javaText(c.in)).toBe(c.java);
    expect(decimalWireText(d)).toBe(c.java);
    if (c.plain !== null) {
      expect(d.toString()).toBe(c.plain);
    } else {
      expect(d.toString()).toBe(c.java);
    }
    expect(JSON.stringify(d)).toBe(JSON.stringify(d.toString()));
  });

  it("the vectors include both wire forms, the exponent-form boundary and negative zero", () => {
    expect([V.cases.length, V.range.length, V.compare.length]).toEqual([194, 21, 37]);
    expect(V.cases.filter((c) => /E/.test(c.java)).length).toBeGreaterThan(20);
    expect(V.cases.filter((c) => !/E/.test(c.java)).length).toBeGreaterThan(20);
    const row = (input: string) => V.cases.find((c) => c.in === input);
    expect(row("-0.00")).toEqual({ in: "-0.00", java: "0.00", plain: "0.00" });
    expect(row("0.000001")).toMatchObject({ java: "0.000001" });
    expect(row("0.0000001")).toMatchObject({ java: "1E-7" });
    expect(row("1E+3")).toMatchObject({ java: "1E+3", plain: "1000" });
    expect(V.cases.filter((c) => c.plain === null).map((c) => c.in)).toEqual(["1E+2000", "1E-1001", "-1E+1001"]);
  });

  it.each(V.range.map((c) => [short(c.in), c] as const))("Java BigDecimal range: %s", (_, c) => {
    // Refused where Java refuses, and also where Java accepts but cannot read its own toString() back (never sendable).
    if (c.java === null || c.javaReadsBack === false) {
      expect(() => Decimal.from(c.in)).toThrow(
        new TypeError("Decimal exponent or scale is outside Java BigDecimal's range"),
      );
      expect(Decimal.isDecimal(c.in)).toBe(false);
    } else {
      const d = Decimal.from(c.in);
      expect(decimalWireText(d)).toBe(c.java);
      // plain (JDK toPlainString) is present where the scale is within +-1000; beyond, toString is the Java text.
      expect(d.toString()).toBe(c.plain ?? c.java);
      // javaReadsBack: Java reads this text back; so does Decimal, to the same wire text.
      if (c.javaReadsBack === true) expect(decimalWireText(Decimal.from(c.java!))).toBe(c.java);
    }
  });
});

describe("compareTo / equals are numeric (Java compareTo), scale ignored", () => {
  it.each(V.compare.map((c) => [`${short(c.a)} vs ${short(c.b)}`, c] as const))("%s", (_, c) => {
    expect(Decimal.from(c.a).compareTo(c.b)).toBe(c.cmp);
    expect(Decimal.from(c.b).compareTo(Decimal.from(c.a))).toBe(0 - c.cmp); // not -c.cmp: -0 is not 0 for toBe
    expect(Decimal.from(c.a).equals(c.b)).toBe(c.cmp === 0);
  });

  it("equals is false for a non-decimal (as Java's equals), compareTo throws", () => {
    for (const other of ["abc", 1.5, null, "1E+2147483648"])
      expect(Decimal.from("1").equals(other as never)).toBe(false);
    expect(() => Decimal.from("1").compareTo("abc")).toThrow(TypeError);
  });

  it("accepts a bigint operand", () => {
    expect(Decimal.from("1000.00").equals(1000n)).toBe(true);
    expect(Decimal.from("0.5").compareTo(1n)).toBe(-1);
  });
});

describe("Decimal.from", () => {
  it("keeps the scale and never goes through a JS number", () => {
    expect(Decimal.from("12.50").toString()).toBe("12.50");
    expect(Decimal.from("9007199254740993").toString()).toBe("9007199254740993");
    expect(Decimal.from("0.1").toString()).toBe("0.1");
  });

  it("takes a bigint, trims surrounding whitespace, and returns a Decimal argument unchanged", () => {
    expect(Decimal.from(-(2n ** 70n)).toString()).toBe("-1180591620717411303424");
    expect(decimalWireText(Decimal.from(5n))).toBe("5");
    const d = Decimal.from(" \t12.50\n");
    expect(d.toString()).toBe("12.50");
    expect(decimalWireText(d)).toBe("12.50");
    expect(Decimal.from(d)).toBe(d);
  });

  it("a scale beyond +-1000 gives Java's exponent form: a function of value and scale, not of the spelling", () => {
    expect(Decimal.from("2.5e+1001").toString()).toBe(`25${"0".repeat(1000)}`);
    expect(Decimal.from("25E+1000").toString()).toBe(`25${"0".repeat(1000)}`);
    expect(Decimal.from("1.0E+1001").toString()).toBe(`10${"0".repeat(1000)}`);
    expect(Decimal.from("10E+1000").toString()).toBe(`10${"0".repeat(1000)}`);
    expect(Decimal.from(`0.${"0".repeat(1000)}1`).toString()).toBe("1E-1001");
    expect(Decimal.from("15E+1001").toString()).toBe("1.5E+1002");
    expect(Decimal.from("-3E-1001").toString()).toBe("-3E-1001");
    expect(Decimal.from("-0E+2000").toString()).toBe("0E+2000");
    expect(Decimal.from("1E+1000").toString()).toBe(`1${"0".repeat(1000)}`);
  });

  it.each(["\u00a01", "1\u2028", "\ufeff1", "\v1"])(
    "refuses %j: only JSON whitespace (space, tab, LF, CR) is trimmed",
    (text) => {
      expect(() => Decimal.from(text)).toThrow(new TypeError("Not a decimal number"));
    },
  );

  it("trims exactly space, tab, LF and CR", () => {
    expect(Decimal.from(" \t\r\n12.50\r\n\t ").toString()).toBe("12.50");
  });

  it("never builds a BigInt from more than 10 exponent digits", () => {
    const spy = vi.spyOn(globalThis, "BigInt");
    try {
      expect(() => Decimal.from(`1E${"9".repeat(1000)}`)).toThrow(TypeError);
      expect(spy.mock.calls.every(([v]) => String(v).length <= 11)).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it("deep equality tells Decimals apart by value and scale; only from() creates one", () => {
    expect(Decimal.from("1")).not.toEqual(Decimal.from("2"));
    expect(Decimal.from("1000")).not.toEqual(Decimal.from("1E+3"));
    expect(Decimal.from("12.50")).toEqual(Decimal.from(" 12.50"));
    const Ctor = Decimal as unknown as new (...a: unknown[]) => Decimal;
    expect(() => new Ctor(Symbol("Decimal constructor key"), "abc", "abc")).toThrow(
      new TypeError("Use Decimal.from to create a Decimal"),
    );
  });

  it("a huge exponent is refused at once; leading exponent zeros are fine", () => {
    expect(() => Decimal.from(`1E${"9".repeat(1_000_000)}`)).toThrow(
      new TypeError("Decimal exponent or scale is outside Java BigDecimal's range"),
    );
    expect(Decimal.from(`1E+${"0".repeat(100_000)}5`).toString()).toBe("100000");
    expect(Decimal.from(`1E-${"0".repeat(100_000)}2`).toString()).toBe("0.01");
  });

  it("trimming is linear too (a long inner run of spaces is refused at once)", () => {
    expect(() => Decimal.from(`1${" ".repeat(200_000)}1`)).toThrow(new TypeError("Not a decimal number"));
    expect(Decimal.from(`${" ".repeat(100_000)}12.50\t`).toString()).toBe("12.50");
  });

  it("is not a JS number: numeric coercion throws, string coercion gives the text", () => {
    const d = Decimal.from("10");
    expect(() => +d).toThrow(TypeError);
    expect(() => Number(d)).toThrow(TypeError);
    expect(() => (d as unknown as number) < 9).toThrow(TypeError);
    expect(() => (d as unknown as number) + 1).toThrow(TypeError);
    expect(() => (d as unknown as string) + "").toThrow(TypeError);
    expect(() => (d as unknown as number) == 10).toThrow(TypeError);
    expect([`${d}`, String(d)]).toEqual(["10", "10"]);
    expect(Object.isFrozen(d)).toBe(true);
  });

  it('default sort() orders by text, not value (hint "string"): callers sort with compareTo', () => {
    const ds = ["10", "9", "-1", "1.5"].map((s) => Decimal.from(s));
    expect([...ds].sort().map(String)).toEqual(["-1", "1.5", "10", "9"]);
    expect([...ds].sort((a, b) => a.compareTo(b)).map(String)).toEqual(["-1", "1.5", "9", "10"]);
  });

  it("compareTo is linear in the digit count (no backtracking on long zero runs)", () => {
    const long = `1${"0".repeat(200_000)}1`;
    expect(Decimal.from(long).compareTo(`${long}0`)).toBe(-1);
    expect(Decimal.from(`${long}.000`).equals(long)).toBe(true);
  });

  it.each([
    "",
    " ",
    "abc",
    "+1",
    ".5",
    "1.",
    "01",
    "-",
    "1e",
    "1E+",
    "0x10",
    "1_000",
    "NaN",
    "Infinity",
    "1,5",
    "1 000",
    "١",
  ])("refuses %j (JSON number syntax only) with a TypeError", (text) => {
    expect(() => Decimal.from(text)).toThrow(new TypeError("Not a decimal number"));
    expect(Decimal.isDecimal(text)).toBe(false);
  });

  it.each([1.5, null, undefined, {}, true])("refuses a %s with a TypeError naming its type", (value) => {
    expect(() => Decimal.from(value as never)).toThrow(
      new TypeError(`A decimal must be a Decimal, a string or a bigint, not ${typeof value}`),
    );
    expect(Decimal.isDecimal(value)).toBe(false);
  });

  it("isDecimal accepts what from accepts", () => {
    for (const v of [Decimal.from("1"), 7n, "12.50", " -1E+3 ", "0", "1E+2147483647"])
      expect(Decimal.isDecimal(v)).toBe(true);
  });

  it("JSON.stringify writes the decimal as a string (its toString()); only the wire codec writes Java's number", () => {
    expect(
      JSON.stringify({ amount: Decimal.from("1E+3"), apr: Decimal.from("12.50"), tiny: Decimal.from("0.0000001") }),
    ).toBe('{"amount":"1000","apr":"12.50","tiny":"0.0000001"}');
  });
});

describe("a Decimal from another copy of the package (branded with Symbol.for)", () => {
  // What another copy's Decimal has: the brand, its text, its Java text, and Decimal's methods.
  const methods = {
    toJSON: () => "",
    equals: () => false,
    compareTo: () => 0,
    [Symbol.toPrimitive](this: { toString(): string }) {
      return this.toString();
    },
  };
  const foreign = (text: string, java?: unknown) =>
    Object.assign(Object.create(null) as object, {
      ...methods,
      toString: () => text,
      [BRAND]: true,
      ...(java === undefined ? {} : { [JAVA_TEXT]: java }),
    });

  it("is instanceof Decimal; unbranded look-alikes are not", () => {
    expect(Decimal.from("1") instanceof Decimal).toBe(true);
    expect(foreign("1")).toBeInstanceOf(Decimal);
    expect(Decimal.isDecimal(foreign("1"))).toBe(true);
    for (const other of [{ toString: () => "1" }, { [BRAND]: "yes" }, null, "1", 1n])
      expect(other instanceof Decimal).toBe(false);
    // With every method and a decimal text, the brand alone decides: missing, or anything but true.
    for (const other of [
      { ...methods, toString: () => "1" },
      { ...methods, toString: () => "1", [BRAND]: "yes" },
      { ...methods, toString: () => "1", [BRAND]: 1 },
    ]) {
      expect(other instanceof Decimal).toBe(false);
      expect(Decimal.isDecimal(other)).toBe(false);
    }
  });

  it("needs Decimal's methods besides the brand and text, so a narrowed value can call them", () => {
    const { equals, compareTo, toJSON, [Symbol.toPrimitive]: toPrimitive } = methods;
    const p = { [Symbol.toPrimitive]: toPrimitive };
    for (const [missing, v] of [
      ["compareTo", { ...p, toString: () => "1", [BRAND]: true, equals, toJSON }],
      ["equals", { ...p, toString: () => "1", [BRAND]: true, compareTo, toJSON }],
      ["toJSON", { ...p, toString: () => "1", [BRAND]: true, equals, compareTo }],
      [
        "toString",
        Object.assign(Object.create(null) as object, {
          [Symbol.toPrimitive]: () => "1",
          [BRAND]: true,
          equals,
          compareTo,
          toJSON,
        }),
      ],
      ["Symbol.toPrimitive", { toString: () => "1", [BRAND]: true, equals, compareTo, toJSON }],
      ["a non-function compareTo", { ...p, toString: () => "1", [BRAND]: true, equals, toJSON, compareTo: 0 }],
    ] as const) {
      expect(v instanceof Decimal, missing).toBe(false);
      expect(Decimal.isDecimal(v), missing).toBe(false);
      expect(() => Decimal.from(v as never), missing).toThrow(TypeError);
    }
  });

  it.each([
    ["its Java text when valid", foreign("1000", "1E+3"), "1000", "1E+3"],
    ["the plain text when it has no Java text", foreign("1000"), "1000", "1000"],
    ["the plain text when its Java text is not a number", foreign("1000", "not a number"), "1000", "1000"],
    ["the plain text when its Java text is not a string", foreign("12.50", 5), "12.50", "12.50"],
    ["the plain text when its Java text is another number", foreign("1000", "1E+4"), "1000", "1000"],
    ["the plain text when its Java text is outside Java's range", foreign("0", "0E+2147483648"), "0", "0"],
    ["its Java text when it is the same number at another scale", foreign("10000", "1.0E+4"), "10000", "1.0E+4"],
    ["the plain text when its Java text has another scale", foreign("1000.0", "1E+3"), "1000.0", "1000.0"],
    ["its Java text in canonical form", foreign("1000", "1e+3"), "1000", "1E+3"],
    ["a normalised plain text", foreign("-0.00"), "0.00", "0.00"],
  ])("is re-read with %s", (_, value, plain, java) => {
    const d = Decimal.from(value as never);
    expect(Object.getPrototypeOf(d)).toBe(Decimal.prototype);
    expect(d.toString()).toBe(plain);
    expect(decimalWireText(d)).toBe(java);
  });

  it("isDecimal and equals report a fault rather than hiding it as false", () => {
    // A get trap that throws is not a refusal: only the TypeError from() refuses with means false.
    const hostile = new Proxy(
      {},
      {
        get: () => {
          throw new Error("trap");
        },
      },
    );
    expect(() => Decimal.isDecimal(hostile)).toThrow(new Error("trap"));
    expect(() => Decimal.from("1").equals(hostile as never)).toThrow(new Error("trap"));
    expect(Decimal.from("1").equals("abc")).toBe(false);
  });

  it("is refused, and not isDecimal, when its text is not a decimal", () => {
    expect(() => Decimal.from(foreign("abc") as never)).toThrow(TypeError);
    expect(Decimal.isDecimal(foreign("abc"))).toBe(false);
  });

  it("an object made from Decimal.prototype is not a Decimal, even with its own text and toPrimitive", () => {
    const forged = Object.assign(Object.create(Decimal.prototype) as object, {
      [BRAND]: true,
      [JAVA_TEXT]: "666",
      toString: () => "1",
      [Symbol.toPrimitive]: () => "1",
    });
    expect(forged instanceof Decimal).toBe(false);
    expect(() => JSON.stringify(forged)).toThrow(TypeError);
    const throwing = {
      ...methods,
      [BRAND]: true,
      toString: () => {
        throw new Error("no text");
      },
    };
    expect(throwing instanceof Decimal).toBe(false);
  });

  it("an object made from Decimal.prototype is not a Decimal, branded or not", () => {
    const forged = Object.assign(Object.create(Decimal.prototype) as object, { [JAVA_TEXT]: "666" });
    expect(forged instanceof Decimal).toBe(false);
    expect(() => decimalWireText(forged as never)).toThrow(TypeError);
    Object.defineProperty(forged, BRAND, { value: true });
    expect(forged instanceof Decimal).toBe(false);
    expect(foreign("abc") instanceof Decimal).toBe(false);
    expect(() => Decimal.from(forged as never)).toThrow(TypeError);
    expect(() => decimalWireText(forged as never)).toThrow(TypeError);
  });

  it("decimalWireText re-reads it rather than trusting its Java text", () => {
    expect(decimalWireText(foreign("1000", "1E+4") as never)).toBe("1000");
    expect(decimalWireText(foreign("1000", "1E+3") as never)).toBe("1E+3");
  });

  it("javaText refuses text that is not a decimal, or that Java's BigDecimal refuses", () => {
    expect(() => javaText("abc")).toThrow(new TypeError("Not a decimal number"));
    for (const c of V.range.filter((r) => r.java === null || r.javaReadsBack === false))
      expect(() => javaText(c.in), c.in).toThrow(TypeError);
  });
});

describe("Decimals across the real ESM and CommonJS builds (npm test builds dist/ first)", () => {
  const root = join(import.meta.dirname, "..");
  type Mod = { Decimal: typeof Decimal; decimalWireText: typeof decimalWireText };

  it.each([
    ["CommonJS", async () => createRequire(import.meta.url)(join(root, "dist/cjs/model/decimal.js")) as Mod],
    ["ESM", async () => (await import(pathToFileURL(join(root, "dist/esm/model/decimal.js")).href)) as Mod],
  ])("%s build: instanceof and from() work both ways and keep the Java text", async (_, load) => {
    const other = await load();
    expect(other.Decimal).not.toBe(Decimal);
    const theirs = other.Decimal.from("1E+3");
    expect(theirs).toBeInstanceOf(Decimal);
    const mine = Decimal.from(theirs);
    expect([mine.toString(), decimalWireText(mine)]).toEqual(["1000", "1E+3"]);
    const back = other.Decimal.from(Decimal.from("1E+3"));
    expect(back).toBeInstanceOf(other.Decimal);
    expect([back.toString(), other.decimalWireText(back)]).toEqual(["1000", "1E+3"]);
    expect(mine.equals(theirs)).toBe(true);
    // Beyond the ±1000 scale switch and at the int limits too.
    for (const text of ["1E+2000", "1.0E+2147483647", "-1E-2147483647", "0E+2147483647"]) {
      const crossed = Decimal.from(other.Decimal.from(text));
      expect([crossed.toString(), decimalWireText(crossed)], text).toEqual([
        Decimal.from(text).toString(),
        decimalWireText(Decimal.from(text)),
      ]);
    }
  });

  it("the built ESM and CommonJS copies accept each other's Decimals", async () => {
    const cjs = createRequire(import.meta.url)(join(root, "dist/cjs/model/decimal.js")) as Mod;
    const esm = (await import(pathToFileURL(join(root, "dist/esm/model/decimal.js")).href)) as Mod;
    expect(esm.Decimal).not.toBe(cjs.Decimal);
    const fromCjs = cjs.Decimal.from("1.0E+2");
    expect(fromCjs).toBeInstanceOf(esm.Decimal);
    const inEsm = esm.Decimal.from(fromCjs);
    expect([inEsm.toString(), esm.decimalWireText(inEsm), inEsm.compareTo(fromCjs)]).toEqual(["100", "1.0E+2", 0]);
    expect(cjs.decimalWireText(esm.Decimal.from("1E-7") as never)).toBe("1E-7");
  });
});
