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
 * Lossless JSON for the wire. Numbers are kept as their source text ({@link JsonNumber}) so amounts and 64-bit
 * integers never pass through a JS `number`. Uses JSON.parse source text access and JSON.rawJSON (Node >= 22; the
 * package requires 24.5): loading this module on a runtime without them throws.
 *
 * The load-time check is a side effect, even though package.json declares `"sideEffects": false`. Both are deliberate
 * and should stay. The check runs wherever this module is loaded. The flag only matters to a bundler: it may drop this
 * module, and its check, when nothing uses its exports, and then nothing needs the check; code that uses an export
 * keeps both. So under a bundler the throw only matters when the module is used, and an import made only to run the
 * check may be dropped.
 * @packageDocumentation
 */
import { brand, hasBrand } from "../util/brand.js";
import { JSON_NUMBER } from "../util/json-number.js";

const BRAND = brand("JsonNumber");

/**
 * A JSON number, kept as its exact source text. Immutable; the constructor accepts only JSON number syntax, and
 * `toJSON` is the only way a JsonNumber reaches the writer as raw number text. `instanceof` also accepts one from
 * another copy of this package (same brand, JSON number text, `toJSON` and `toString` methods); for writing, only its
 * `toJSON` counts.
 */
export class JsonNumber {
  /** @throws TypeError when `text` is not JSON number syntax. */
  constructor(readonly text: string) {
    if (!isNumberText(text)) throw new TypeError("Not a JSON number");
    Object.defineProperty(this, BRAND, { value: true });
    Object.freeze(this);
  }
  toString(): string {
    return this.text;
  }
  /** A plain `JSON.stringify` writes the number exactly, too. */
  toJSON(): unknown {
    // Checked here too: an object made from JsonNumber.prototype without the constructor must not write raw text.
    if (!isNumberText(this.text)) throw new TypeError("Not a JSON number");
    return rawJSON(this.text);
  }
  static [Symbol.hasInstance](v: unknown): boolean {
    return hasBrand(v, BRAND, ["toJSON", "toString"]) && isNumberText((v as JsonNumber).text);
  }
}

function isNumberText(text: unknown): boolean {
  return typeof text === "string" && JSON_NUMBER.test(text);
}

export type JsonValue = null | boolean | string | JsonNumber | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

interface ReviverContext {
  source?: string;
}
type Reviver = (this: unknown, key: string, value: unknown, context?: ReviverContext) => unknown;
const nativeParse = JSON.parse as unknown as (text: string, reviver: Reviver) => unknown;
const maybeRawJSON = (JSON as unknown as { rawJSON?(text: string): unknown }).rawJSON;

// Checked once, at load: without these, every number would fail to parse or be written through a JS number.
const hasSourceText = (() => {
  let source: unknown;
  nativeParse("1", (_key, value, context) => ((source = context?.source), value));
  return source === "1";
})();
if (typeof maybeRawJSON !== "function" || !hasSourceText) {
  throw new Error("The LPG SDK needs JSON.rawJSON and JSON.parse source text access (Node.js 24.5 or later)");
}
const rawJSON: (text: string) => unknown = maybeRawJSON;

/**
 * Parses JSON text; every number becomes a {@link JsonNumber} holding its source text (the reviver's
 * `context.source`).
 * @throws SyntaxError "JSON parse error (source text withheld)" ({@link syntaxCause}) for the errors JSON.parse
 * throws: a SyntaxError (invalid JSON) or a RangeError (very deep nesting). The text, here decrypted payload, never
 * reaches an error message. Any other error is a fault, not bad input, and is rethrown as it is; none can carry the
 * text (the reviver only builds a JsonNumber from number text JSON.parse already read, and its message is fixed).
 */
export function parseJson(text: string): JsonValue {
  try {
    return nativeParse(text, (_key, value, context) =>
      typeof value === "number" ? new JsonNumber(context?.source as string) : value,
    ) as JsonValue;
  } catch (e) {
    const out = syntaxCause(e); // rethrows anything but a SyntaxError or RangeError
    // A truncated body has no V8 position; its end is where the parse stopped.
    if (!("position" in out) && (e as SyntaxError).message === V8_TRUNCATED) {
      Object.assign(out, { position: text.length });
    }
    throw out;
  }
}

/**
 * An escape JSON.stringify writes: a lone surrogate or a control character, as `\uXXXX` that is not itself escaped
 * (`run`: the even run of escaped backslashes before it, kept as is).
 */
const ESCAPE = /(?<!\\)((?:\\\\)*)\\u(d[89a-f][0-9a-f]{2}|00[01][0-9a-f])/g;

/**
 * Serialises a JSON value compactly, with the bytes Java sends (Jackson, then `getBytes(UTF_8)`): a lone surrogate is
 * `?` and control characters are escaped in upper-case hex (`\u001F`). {@link JsonNumber}s are written verbatim, so
 * numbers are Java's only if they hold Java's text (the codec writes Java-typed fields that way). Key order is the
 * object's: JavaScript puts integer-like keys ("1", "42") first, where Jackson keeps insertion order.
 */
export function stringifyJson(value: JsonValue): string {
  return JSON.stringify(value, jsonReplacer).replace(ESCAPE, (_, run: string, hex: string) =>
    hex[0] === "d" ? run + "?" : `${run}\\u${hex.toUpperCase()}`,
  );
}

/**
 * A `JSON.stringify` replacer that writes `bigint`s (plain `JSON.stringify` throws on them) as exact JSON numbers;
 * {@link JsonNumber}s are exact through their own `toJSON`, and other values are written as usual (objects with a
 * `toJSON`, such as `Date`, use it). For logging and inspection: it does not produce the Java wire bytes (escapes,
 * number forms); the wire goes through the internal `stringifyJson` after the codec. Example: `JSON.stringify(v, jsonReplacer)`.
 */
export function jsonReplacer(_key: string, value: unknown): unknown {
  // JsonNumbers need no branch: their toJSON runs before the replacer.
  return typeof value === "bigint" ? rawJSON(value.toString()) : value;
}

/** True for a JSON object (not an array, null or a {@link JsonNumber}). */
export function isJsonObject(v: JsonValue | undefined): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof JsonNumber);
}

const WITHHELD = "JSON parse error (source text withheld)";
/** V8's message for a body that ends early; it carries no position, so parseJson reports the end of the text. */
const V8_TRUNCATED = "Unexpected end of JSON input";
/** V8's own trailing position clause, anchored at the end so digits inside the quoted source text never match. */
const V8_POSITION = / (?:in|after) JSON at position (\d+)(?: \(line \d+ column \d+\))?$/;

/**
 * A JSON error without its message: V8 quotes the source text, which here is decrypted payload. Only V8's own
 * trailing "in (or after) JSON at position N (line L column C)" is read, never digits from the quoted text.
 * @param e what JSON.parse (or {@link parseJson}) threw: a SyntaxError, or a RangeError (very deep nesting). Pass
 * only that: any SyntaxError or RangeError becomes the withheld JSON error.
 * @throws `e` itself when it is anything else: a fault is not disguised as bad JSON.
 */
export function syntaxCause(e: unknown): SyntaxError & { position?: number } {
  if (!(e instanceof SyntaxError || e instanceof RangeError)) throw e;
  if (e instanceof SyntaxError && e.message === WITHHELD) return e; // already withheld (parseJson): keep its position
  const out = new SyntaxError(WITHHELD);
  const position = V8_POSITION.exec(e.message)?.[1];
  return position === undefined ? out : Object.assign(out, { position: Number(position) });
}
