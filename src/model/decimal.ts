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
import { brand, hasBrand, readBrand } from "../util/brand.js";
import { JSON_NUMBER } from "../util/json-number.js";

/** Scales beyond +-this are printed in Java's exponent form instead of being expanded (still exact, still valid JSON). */
const MAX_EXPANDED_SCALE = 1000;
/** Java `BigDecimal(String)` refuses an exponent or a scale beyond the `int` range. */
const JAVA_INT_MAX = 2n ** 31n - 1n;

const CONSTRUCT = Symbol("Decimal constructor key");
const BRAND = brand("Decimal");
/**
 * The Java `BigDecimal.toString()` text (what the wire codec writes), also readable across package copies. A data
 * slot, not a brand: the brand helpers give it the shared `Symbol.for` key and read it.
 */
const JAVA_TEXT = brand("Decimal.javaText");
/** What a Decimal from another copy of the package must have besides its brand: the methods the type promises. */
const METHODS = ["toString", "toJSON", "equals", "compareTo", Symbol.toPrimitive];

/**
 * An exact decimal number (Java `BigDecimal` on the wire). String-backed: it never passes through a JS `number`,
 * so `0.1`, `20000.00` and `9007199254740993` are kept exactly, scale included (`12.50` stays `12.50`).
 * `toString()` is the plain text (`1E+3` gives `1000`), except for a scale beyond +-1000, where it is Java's
 * `toString()` (`15E+1001` gives `1.5E+1002`; exponent form unless every digit is written): a function of value and
 * scale. Negative zero is zero (`-0.00` is `0.00`), as BigDecimal has no negative zero. Values Java's BigDecimal
 * cannot hold (exponent or scale beyond the `int` range), or whose Java text Java cannot read back (adjusted exponent
 * beyond the `int` range), are refused.
 * Instances are branded with `Symbol.for("@amazon/amazon-lpg-api-sdk-js/Decimal")`: `instanceof Decimal` and
 * {@link Decimal.from} accept a Decimal from another copy of this package in the same process (ESM and CJS builds),
 * when it also has a decimal text and Decimal's methods.
 */
export class Decimal {
  /** Read only on a value `#own` accepted or {@link Decimal.from} returned, never after `instanceof`. */
  readonly #text: string;

  /** Not callable from outside the module (`private` is TypeScript-only, so the key is checked at runtime too). */
  private constructor(key: symbol, text: string, java: string) {
    if (key !== CONSTRUCT) throw new TypeError("Use Decimal.from to create a Decimal");
    this.#text = text;
    Object.defineProperty(this, BRAND, { value: true });
    // Enumerable, so deep-equality checks (test toEqual) tell Decimals apart by value and scale.
    Object.defineProperty(this, JAVA_TEXT, { value: java, enumerable: true });
    Object.freeze(this);
  }

  /**
   * A Decimal is not a JS number or an implicit string: `<`, `>`, `+` (unary and binary), `==` against a number,
   * string, bigint, boolean or symbol, `Number(d)` and arithmetic throw a TypeError instead of silently comparing
   * strings, concatenating or rounding through a double (`==` with an object, null or undefined does not convert, as
   * always). Every string conversion (hint "string") gives {@link Decimal.toString}: `String(d)`, template literals,
   * `join()`, and `Array.prototype.sort()` without a comparator, which therefore orders by text (`10` before `9`), so
   * sort with `compareTo`.
   */
  [Symbol.toPrimitive](hint: string): string {
    if (hint !== "string")
      throw new TypeError(
        "A Decimal is not a JS number: use compareTo/equals, String(d), or Number(d.toString()) deliberately",
      );
    return this.#text;
  }

  /** True for a Decimal made by this copy of the package (its private field, not its prototype). */
  static #own(value: unknown): boolean {
    return typeof value === "object" && value !== null && #text in value;
  }

  /** `instanceof` that also accepts a Decimal branded by another copy of this package, with Decimal's methods. */
  static [Symbol.hasInstance](value: unknown): boolean {
    if (Decimal.#own(value)) return true;
    if (!hasBrand(value, BRAND, METHODS)) return false;
    // A foreign Decimal comes from another copy's class, never from this prototype without the constructor.
    if (Object.prototype.isPrototypeOf.call(Decimal.prototype, value)) return false;
    // ...and has a decimal text. A look-alike whose text conversion throws is not a Decimal (that error is dropped).
    try {
      return !(parse(String(value)) instanceof TypeError);
    } catch {
      return false;
    }
  }

  /**
   * Creates a decimal from its text (JSON number syntax, e.g. `"12.50"`, `"-3"`, `"1E+3"`) or a bigint.
   * JS numbers are refused on purpose: they cannot carry exact amounts.
   * @throws TypeError when the value is not a decimal, or is outside Java BigDecimal's range.
   */
  static from(value: Decimal | string | bigint): Decimal {
    if (Decimal.#own(value)) return value as Decimal;
    // A Decimal from another copy of the package: re-read its text. Its Java text is kept (canonicalised) only when it
    // is a valid in-range decimal with exactly this plain text: the same value, and the same scale where the plain
    // text shows one (a negative scale exists only in the Java text). Otherwise the wire text is the Java text of the plain text.
    if (value instanceof Decimal) {
      const plain = normalise(String(value));
      const java = readBrand(value, JAVA_TEXT);
      const same = typeof java === "string" && !(parse(java) instanceof TypeError) && normalise(java) === plain;
      return new Decimal(CONSTRUCT, plain, javaText(same ? java : plain));
    }
    if (typeof value === "bigint") return new Decimal(CONSTRUCT, value.toString(), value.toString());
    if (typeof value !== "string") {
      throw new TypeError(`A decimal must be a Decimal, a string or a bigint, not ${typeof value}`);
    }
    const text = trimJsonSpace(value);
    return new Decimal(CONSTRUCT, normalise(text), javaText(text));
  }

  /**
   * True exactly when {@link Decimal.from} accepts `value`. A TypeError (how `from` refuses) means false; any other
   * error (a getter throwing an Error, say) propagates. A foreign look-alike whose text conversion throws is not a
   * Decimal (false).
   */
  static isDecimal(value: unknown): boolean {
    return Decimal.#tryFrom(value) !== undefined;
  }

  /** {@link Decimal.from}, or undefined on a TypeError (how it refuses); any other error is a fault and propagates. */
  static #tryFrom(value: unknown): Decimal | undefined {
    try {
      return Decimal.from(value as Decimal);
    } catch (e) {
      if (e instanceof TypeError) return undefined;
      throw e;
    }
  }

  /**
   * The plain decimal text (`"12.50"`); Java's `toString()` for a scale beyond +-1000. A negative scale is not
   * shown (`1E+3` prints `1000`), so `Decimal.from(d.toString())` can send a different wire text than `d`.
   */
  toString(): string {
    return this.#text;
  }

  /** JSON.stringify writes the decimal as a string; the SDK's wire codec writes it as a JSON number. */
  toJSON(): string {
    return this.#text;
  }

  /**
   * Numeric equality (`1000` equals `1000.00`), as Java's `compareTo(other) == 0`; false for anything
   * {@link Decimal.from} refuses (a TypeError), while any other error is a fault and propagates. Unlike Java's
   * `BigDecimal.equals`, the scale does not matter.
   */
  equals(other: Decimal | string | bigint): boolean {
    const o = Decimal.#tryFrom(other);
    return o !== undefined && compareText(this.#text, o.#text) === 0;
  }

  /** -1, 0 or 1 (Java `compareTo`). @throws TypeError when `other` is not a decimal. */
  compareTo(other: Decimal | string | bigint): number {
    return compareText(this.#text, Decimal.from(other).#text);
  }
}

/**
 * The text Java's `BigDecimal.toString()` gives for `new BigDecimal(text)`: the unscaled digits with the point
 * placed by the scale when scale >= 0 and the adjusted exponent is >= -6 (`12.50`, `0.000001`), otherwise one digit,
 * the rest after a point, and `E<adjusted>` (`1E+3`, `1.0E+2`, `1E-7`, `0E-7`). Zero has no sign.
 * @throws TypeError when `text` is not JSON number syntax, or is outside Java BigDecimal's range.
 */
export function javaText(text: string): string {
  const { minus, digits, scale, adjusted } = parseOrThrow(text);
  const sign = minus && digits !== "0" ? "-" : "";
  if (scale >= 0n && adjusted >= -6n) {
    const s = Number(scale);
    if (s === 0) return sign + digits;
    const padded = digits.padStart(s + 1, "0");
    return `${sign}${padded.slice(0, padded.length - s)}.${padded.slice(padded.length - s)}`;
  }
  return `${sign}${digits[0]}${digits.length > 1 ? "." + digits.slice(1) : ""}E${adjusted >= 0n ? "+" : ""}${adjusted}`;
}

/** The Java `BigDecimal.toString()` text of a Decimal (the wire form). A foreign copy's Decimal is re-read first. */
export function decimalWireText(d: Decimal): string {
  return readBrand(Decimal.from(d), JAVA_TEXT) as string;
}

const RANGE = "Decimal exponent or scale is outside Java BigDecimal's range";

/** A decimal text in BigDecimal terms: the unscaled digits (no leading zeros), the scale and the adjusted exponent. */
interface Parts {
  minus: boolean;
  int: string;
  frac: string;
  /** The written exponent, or undefined when there is none. */
  expText: string | undefined;
  digits: string;
  scale: bigint;
  /** precision - 1 - scale: the exponent of Java's `toString()` exponent form. */
  adjusted: bigint;
}

/**
 * The parts of a text Java's `new BigDecimal(text)` accepts (exponent and scale fit an `int`) and whose Java
 * `toString()` Java can read back (adjusted exponent fits an `int`); otherwise the TypeError to throw. The one place
 * a text's digits, scale and adjusted exponent are derived (normalise only moves the decimal point for display).
 */
function parse(text: string): Parts | TypeError {
  const m = JSON_NUMBER.exec(text);
  if (!m) return new TypeError("Not a decimal number");
  const [, minus, int, frac = "", expText] = m;
  // Significant exponent digits first: an int has at most 10, and BigInt() of a huge digit run is super-linear.
  const expDigits = (expText ?? "").replace(/^[+-]?0*/, "");
  if (expDigits.length > 10) return new TypeError(RANGE);
  const exp = BigInt(`${expText?.startsWith("-") ? "-" : ""}${expDigits || "0"}`);
  const digits = (int + frac).replace(/^0+(?=\d)/, "");
  const scale = BigInt(frac.length) - exp;
  const adjusted = BigInt(digits.length - 1) - scale;
  const fits = (n: bigint) => n <= JAVA_INT_MAX && -n <= JAVA_INT_MAX;
  if (!(fits(exp) && fits(scale) && fits(adjusted))) return new TypeError(RANGE);
  return { minus: minus === "-", int, frac, expText, digits, scale, adjusted };
}

function parseOrThrow(text: string): Parts {
  const p = parse(text);
  if (p instanceof TypeError) throw p;
  return p;
}

function normalise(text: string): string {
  const { minus, int, frac, expText, digits: unscaled, scale } = parseOrThrow(text);
  if (scale > BigInt(MAX_EXPANDED_SCALE) || -scale > BigInt(MAX_EXPANDED_SCALE)) return javaText(text);
  // BigDecimal has no negative zero: "-0", "-0.00" and "-0E+3" are zero.
  const sign = minus && unscaled !== "0" ? "-" : "";
  if (expText === undefined) return sign === "" && minus ? text.slice(1) : text;
  const exp = Number(expText);
  // Shift the decimal point: digits = int+frac, point after (int.length + exp) digits.
  let digits = int + frac;
  let point = int.length + exp;
  if (point <= 0) {
    digits = "0".repeat(1 - point) + digits;
    point = 1;
  } else if (point > digits.length) {
    digits = digits + "0".repeat(point - digits.length);
  }
  const intPart = digits.slice(0, point).replace(/^0+(?=\d)/, "");
  const fracPart = digits.slice(point);
  return `${sign}${intPart}${fracPart ? "." + fracPart : ""}`;
}

/**
 * Compares two decimal texts numerically, as Java's `compareTo`: sign, then adjusted exponent, then digits. No
 * power of ten is built, so it costs the same for `1E+2000000000` as for `1`.
 */
function compareText(a: string, b: string): number {
  const x = magnitude(a);
  const y = magnitude(b);
  if (x.sign !== y.sign) return x.sign < y.sign ? -1 : 1;
  if (x.sign === 0) return 0;
  const m =
    x.adjusted !== y.adjusted
      ? x.adjusted < y.adjusted
        ? -1
        : 1
      : x.digits < y.digits
        ? -1
        : x.digits > y.digits
          ? 1
          : 0;
  return m === 0 ? 0 : x.sign * m;
}

/** Sign, significant digits (no leading or trailing zeros) and adjusted exponent of a decimal text. */
function magnitude(text: string): { sign: number; digits: string; adjusted: bigint } {
  const { minus, digits, adjusted } = parseOrThrow(text);
  if (digits === "0") return { sign: 0, digits: "", adjusted: 0n };
  return { sign: minus ? -1 : 1, digits: withoutTrailingZeros(digits), adjusted };
}

/** `s` without its trailing zeros, in linear time (an unanchored `/0+$/` backtracks on long inner runs of zeros). */
function withoutTrailingZeros(s: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === "0") end--;
  return s.slice(0, end);
}

/** `s` without leading and trailing JSON whitespace (space, tab, LF, CR), in linear time; Java trims nothing. */
function trimJsonSpace(s: string): string {
  const space = (i: number) => s[i] === " " || s[i] === "\t" || s[i] === "\n" || s[i] === "\r";
  let start = 0;
  let end = s.length;
  while (start < end && space(start)) start++;
  while (end > start && space(end - 1)) end--;
  return s.slice(start, end);
}
