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
 * Model <-> wire JSON, driven by {@link schema}. Matches the Java SDK's google-http-client codec on the wire:
 * nulls omitted, primitives always sent, decimals and longs exact, dates RFC 3339 with milliseconds in UTC, keys
 * sorted. Reading follows the Java SDK's google-http-client parser: integer text into primitive integers, fractions
 * truncated into integers, `Boolean.valueOf` for boolean strings, lenient RFC 3339 dates. Unlike Java, members the
 * SDK does not model are kept on each decoded object (non-enumerable, read-only) and sent again when that object is
 * sent; a spread copy of an object does not carry the unmodelled members of the copied object (nested decoded objects
 * keep theirs). Java references are to the public Java SDK, amzn/amazon-lpg-api-sdk-java 1.0.0 (google-http-client
 * 1.47.1). D-enum, D-null, D-fraction and D-calendar tag the deliberate differences from the Java SDK 1.0.0, each
 * stated where it is tagged (the package README lists them under "Differences from Java"). Every export but
 * {@link unknownFields} is internal: the client and the request pipeline use them.
 */
import { LPGInvalidResponseError } from "../errors/errors.js";
import { printable } from "../util/printable.js";
import * as E from "../model/enums.js";
import { Decimal, decimalWireText } from "../model/decimal.js";
import { JsonNumber, isJsonObject, type JsonObject, type JsonValue } from "./json.js";
import { schema, type FieldType, type SchemaName } from "./schema.js";
import { brand, readBrand } from "../util/brand.js";

/** Shared by every copy of this package (ESM and CJS side by side). */
const UNKNOWN = brand("Model.unknownFields");
/** The schema name of a decoded object (not enumerable). */
const KIND = brand("Model.schemaName");
type Model = Record<string, unknown>;

/** Longest text a message shows of a value or name (the rest is shown as "..."). */
const SHOWN_MAX = 100;

/** Sets an own data member, also for names like `__proto__` (plain assignment would set the prototype). */
function setOwn(o: object, k: string, v: unknown): void {
  Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
}

/**
 * Text for a message: its first {@link SHOWN_MAX} characters (never half a surrogate pair), controls escaped.
 * @internal
 */
export function shown(text: string): string {
  if (text.length <= SHOWN_MAX) return printable(text);
  const cut = /[\uD800-\uDBFF]/.test(text[SHOWN_MAX - 1]!) ? SHOWN_MAX - 1 : SHOWN_MAX;
  return printable(text.slice(0, cut)) + "...";
}

/**
 * The JSON members of a decoded object that the SDK does not model (undefined when there were none, and for anything
 * that is not a decoded object): frozen, and sent back unchanged with the model. A spread copy (`{ ...model }`) does
 * not carry them. Numbers inside are kept exactly as received, as `JsonNumber` values (`String(n)` gives the text).
 */
export function unknownFields(model: object): Readonly<JsonObject> | undefined {
  return readBrand(model, UNKNOWN) as Readonly<JsonObject> | undefined;
}

// ---------------------------------------------------------------------------------------------- encode

/**
 * Whether `v` can be a model object: a plain or class-instance object, not an array, Date, Map, Decimal or other
 * built-in.
 * @internal
 */
export function isModelObject(v: unknown): v is object {
  return (
    Object.prototype.toString.call(v) === "[object Object]" && !(v instanceof Decimal) && !(v instanceof JsonNumber)
  );
}

/**
 * The run-time form of javac's type check on a model argument: a TypeError unless `v` is a model object that is not
 * a decoded model of another type and has no member (with a value) that `name` does not have. Returns `v`.
 * @internal
 */
export function checkModel<T>(v: T, name: SchemaName, path: string = name): T {
  if (!isModelObject(v)) throw new TypeError(`${path} must be an object`);
  const kind = readBrand(v, KIND);
  if (kind !== undefined && kind !== name) throw new TypeError(`${path} must be of type ${name}, not ${String(kind)}`);
  const names = schema(name).names;
  for (const k of Object.keys(v)) {
    if ((v as Model)[k] !== undefined && !names.has(k))
      throw new TypeError(`${path} must be of type ${name}: ${name} has no member "${shown(k)}"`);
  }
  return v;
}

/**
 * Encodes a model as its wire JSON object, with the unmodelled members of a decoded model.
 * @throws TypeError for a value of the wrong type (nothing is sent).
 * @internal
 */
export function encode(model: object, name: SchemaName, path: string = name): JsonObject {
  checkModel(model, name, path);
  const s = schema(name);
  const m = model as Model;
  const out: JsonObject = {};
  const unknown = unknownFields(model);
  // Disjoint from the modelled members by construction (decode keeps only names the schema lacks; the store is frozen).
  if (unknown) for (const [k, v] of Object.entries(unknown)) setOwn(out, k, v);
  for (const f of s.fields) {
    const v = m[f.name];
    const enc = encodeValue(v, f.type, `${path}.${f.name}`, f.emptyListDefault === true);
    if (f.type === "enum" && typeof enc === "string") requireKnownEnumArgument(f.name, enc, `${path}.${f.name}`);
    else if (Array.isArray(enc) && typeof f.type === "object" && "list" in f.type && f.type.list === "enum") {
      enc.forEach((x, i) => requireKnownEnumArgument(f.name, x as string, `${path}.${f.name}[${i}]`));
    }
    if (enc !== undefined) out[f.wire] = enc;
  }
  return sortKeys(out);
}

/**
 * The keys in UTF-16 code-unit order (default `sort()`), which is Java's `String.compareTo` order, as
 * google-http-client writes a DTO's fields. A JS object lists integer-like names first, in numeric order, whatever
 * the insertion order; no DTO field has such a name, and Java never sends the unmodelled members that may.
 */
function sortKeys(o: JsonObject): JsonObject {
  const sorted: JsonObject = {};
  for (const k of Object.keys(o).sort()) setOwn(sorted, k, o[k]);
  return sorted;
}

/** The wire value of a member, or undefined to leave the member out. */
function encodeValue(v: unknown, t: FieldType, path: string, emptyListDefault = false): JsonValue | undefined {
  if (typeof t === "object") {
    if ("obj" in t) {
      if (v === undefined || v === null) return undefined;
      return encode(v as object, t.obj as SchemaName, path);
    }
    if (v === undefined || v === null) return emptyListDefault ? [] : undefined;
    if (!Array.isArray(v)) throw new TypeError(`${path} must be an array`);
    // A null element is refused (README, "requests refused locally"): Java throws a NullPointerException for
    // `allowedUpdates` and silently drops it from `repayments`; neither is what the caller meant. Indexed, so a hole in
    // a sparse array is refused too.
    const out: JsonValue[] = [];
    for (let i = 0; i < v.length; i++) {
      const x: unknown = v[i];
      if (x === undefined || x === null) throw new TypeError(`${path}[${i}] must not be null`);
      out.push(encodeValue(x, t.list, `${path}[${i}]`)!);
    }
    return out;
  }
  switch (t) {
    case "int":
      return new JsonNumber(String(toInt(v ?? 0, path)));
    case "long":
      return new JsonNumber(toLong(v ?? 0n, path).toString());
    case "boolean":
      return toBool(v ?? false, path);
  }
  if (v === undefined || v === null) return undefined;
  switch (t) {
    case "string":
    case "enum":
      if (typeof v !== "string") throw new TypeError(`${path} must be a string`);
      return v;
    case "decimal":
      return new JsonNumber(decimalWireText(toDecimal(v, path)));
    case "date":
      return formatDate(v, path);
    case "Boolean":
      return toBool(v, path);
    case "Integer":
      return new JsonNumber(String(toInt(v, path)));
    case "Long":
      return new JsonNumber(toLong(v, path).toString());
    case "map": {
      // A plain object only, as Java's member is a Map<String,String>: a JS Map, a Date or a class instance is refused
      // (a Map's entries and a getter are not own entries, so they would be lost).
      const proto: unknown = typeof v === "object" ? Object.getPrototypeOf(v) : undefined;
      if (!isModelObject(v) || (proto !== Object.prototype && proto !== null))
        throw new TypeError(`${path} must be an object of strings`);
      const o: JsonObject = {};
      // In the caller's order (integer-like keys first, as a JS object lists them), null values left out, as
      // google-http-client writes a Map.
      for (const [k, x] of Object.entries(v)) {
        if (x === undefined || x === null) continue;
        if (typeof x !== "string") throw new TypeError(`${path}.${shown(k)} must be a string`);
        setOwn(o, k, x);
      }
      return o;
    }
  }
}

/** An optional minus sign and ASCII digits (a JSON integer token's form; leading zeros allowed). */
const INTEGER_TOKEN = /^-?\d+$/;
/** Longest integer token in the 64-bit range (`-9223372036854775808`); longer text is refused (also with zeros). */
const MAX_INTEGER_TOKEN = 20;
const INT_MIN = -2147483648;
const INT_MAX = 2147483647;
const LONG_MIN = -(2n ** 63n);
const LONG_MAX = 2n ** 63n - 1n;

/**
 * A Java `int`: a JS integer in the 32-bit range (TypeError otherwise).
 * @internal
 */
export function toInt(v: unknown, path: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < INT_MIN || v > INT_MAX) {
    throw new TypeError(`${path} must be a 32-bit integer`);
  }
  return v;
}

/**
 * A Java `long`: a bigint, or (for a JS caller) a safe-integer number or an integer string of at most 20 characters,
 * which convert to it exactly; anything else, or a value outside the 64-bit range, is a TypeError. The model types
 * say `bigint`.
 */
function toLong(v: unknown, path: string): bigint {
  let b: bigint;
  if (typeof v === "bigint") b = v;
  else if (typeof v === "number" && Number.isSafeInteger(v)) b = BigInt(v);
  else if (typeof v === "string" && v.length <= MAX_INTEGER_TOKEN && INTEGER_TOKEN.test(v)) b = BigInt(v);
  else throw new TypeError(`${path} must be a bigint, a safe integer or an integer string (64-bit)`);
  if (b < LONG_MIN || b > LONG_MAX) throw new TypeError(`${path} is out of the 64-bit range`);
  return b;
}

/**
 * A boolean (TypeError otherwise).
 * @internal
 */
export function toBool(v: unknown, path: string): boolean {
  if (typeof v !== "boolean") throw new TypeError(`${path} must be a boolean`);
  return v;
}

const DECIMAL_INPUT = "must be a Decimal, a decimal string or a bigint";

/**
 * A Decimal, a decimal string or a bigint; never a JS number (it may be rounded already). TypeError otherwise.
 * @internal
 */
export function toDecimal(v: unknown, path: string): Decimal {
  if (typeof v === "number") throw new TypeError(`${path} ${DECIMAL_INPUT} (never a JS number)`);
  if (typeof v !== "string" && typeof v !== "bigint" && !(v instanceof Decimal))
    throw new TypeError(`${path} ${DECIMAL_INPUT}, not ${typeof v}`);
  try {
    return Decimal.from(v);
  } catch (e) {
    // Decimal.from refuses a string with a TypeError that does not name the member; anything else is not a refusal.
    if (e instanceof TypeError) throw new TypeError(`${path} ${DECIMAL_INPUT}: ${e.message}`, { cause: e });
    throw e;
  }
}

/**
 * `yyyy-MM-ddTHH:mm:ss.SSSZ` in UTC (Java DateMapper / google DateTime). Years 0001-9999 only: a later year has no
 * RFC 3339 form, and Java writes the year of era, so it would send year 0000 as 0001 (README, "requests refused
 * locally"). The calendar is proleptic Gregorian, so a date before 1582-10-15 is sent as the instant it is (Java
 * sends the Julian date: README D-calendar).
 * @internal
 */
export function formatDate(v: unknown, path = "date"): string {
  if (!(v instanceof Date) || Number.isNaN(v.getTime())) throw new TypeError(`${path} must be a valid Date`);
  const y = v.getUTCFullYear();
  if (y < 1 || y > 9999) throw new TypeError(`${path} must be a Date in the years 0001 to 9999`);
  return v.toISOString();
}

// ---------------------------------------------------------------------------------------------- decode

/**
 * Decodes a wire JSON object; JSON `null` is an empty object, as Java's parser gives an empty DTO for it.
 * @throws LPGInvalidResponseError for a value of the wrong JSON type.
 * @internal
 */
export function decode(json: JsonValue, name: SchemaName, path: string = name): Model {
  if (json === null) return decode({}, name, path);
  if (!isJsonObject(json)) throw bad(path);
  const s = schema(name);
  const out: Model = {};
  let unknown: JsonObject | undefined;
  for (const [k, v] of Object.entries(json)) {
    if (!s.byWire.has(k)) setOwn((unknown ??= {}), k, v);
  }
  for (const f of s.fields) {
    const has = Object.hasOwn(json, f.wire);
    const v = decodeValue(has ? json[f.wire] : undefined, f.type, `${path}.${f.wire}`, f.emptyListDefault === true);
    if (v !== undefined) out[f.name] = v;
  }
  if (unknown) Object.defineProperty(out, UNKNOWN, { value: deepFreeze(unknown), enumerable: false });
  Object.defineProperty(out, KIND, { value: name });
  if (name === "Application") resolveStatusReasonCode(out);
  return out;
}

/**
 * Java resolves `statusReasonCode` by status (ApplicationDetailsMapperImpl.getStatusReasonCode): kept for ABANDONED,
 * and for REJECTED with a `rejectionCategory`; dropped otherwise.
 */
function resolveStatusReasonCode(app: Model): void {
  const d = app.details as Model | undefined;
  if (!d || d.statusReasonCode === undefined) return;
  const status = app.applicationStatus;
  if (status === "ABANDONED") return;
  if (status === "REJECTED" && d.rejectionCategory !== undefined) return;
  delete d.statusReasonCode;
}

/** Freezes a JSON value and everything in it (JsonNumber is frozen already). */
function deepFreeze<T extends JsonValue>(v: T): T {
  if (typeof v === "object" && v !== null && !Object.isFrozen(v)) {
    for (const x of Object.values(v)) deepFreeze(x);
    Object.freeze(v);
  }
  return v;
}

function bad(path: string): LPGInvalidResponseError {
  return new LPGInvalidResponseError(`Invalid response: unexpected value for ${path}`);
}

/** The model value of a wire member, or undefined to leave the member out. */
function decodeValue(v: JsonValue | undefined, t: FieldType, path: string, emptyListDefault = false): unknown {
  if (typeof t === "object") {
    if ("obj" in t) return v === undefined || v === null ? undefined : decode(v, t.obj as SchemaName, path);
    if (v === undefined || v === null) return emptyListDefault ? [] : undefined;
    if (!Array.isArray(v)) throw bad(path);
    // A null element is an undefined slot (README D-null), so writing the list back is a TypeError and nothing is sent.
    // Java fails such a GET for an enum list ("No enum constant") and reads an empty object for an object list (sent
    // back as {}); neither sends the list with the element left out.
    return v.map((x, i) => (x === null ? undefined : decodeValue(x, t.list, `${path}[${i}]`)));
  }
  switch (t) {
    case "int":
      return v === undefined || v === null ? 0 : readInt(v, path, true);
    case "long":
      return v === undefined || v === null ? 0n : readLong(v, path, true);
    case "boolean":
      return v === undefined || v === null ? false : readBool(v, path);
  }
  if (v === undefined || v === null) return undefined;
  switch (t) {
    case "string":
    case "enum":
      if (typeof v !== "string") throw bad(path);
      return v;
    case "decimal":
      // A JSON number only, as in Java (google-http-client refuses a string in a BigDecimal member), and one BigDecimal
      // can hold (not an exponent beyond its int scale: Java throws NumberFormatException).
      if (!(v instanceof JsonNumber) || !Decimal.isDecimal(v.text)) throw bad(path);
      return Decimal.from(v.text);
    case "date":
      if (typeof v !== "string") throw bad(path);
      return parseDate(v, path);
    case "Boolean":
      return readBool(v, path);
    case "Integer":
      return readInt(v, path, false);
    case "Long":
      return readLong(v, path, false);
    case "map": {
      if (!isJsonObject(v)) throw bad(path);
      const o: Record<string, string> = {};
      for (const [k, x] of Object.entries(v)) {
        if (x === null) continue;
        if (typeof x !== "string") throw bad(`${path}.${shown(k)}`);
        setOwn(o, k, x);
      }
      return o;
    }
  }
}

/*
 * Integers, as google-http-client + Jackson read them:
 * - a JSON integer is exact; out of range is refused;
 * - a JSON number with a fraction or an exponent is read as a double, refused outside the range, then truncated
 *   toward zero (Jackson `convertNumberToInt/Long`: `(int) d`, `(long) d`);
 * - a JSON string is read by `Integer.valueOf` / `Long.valueOf`, into a primitive `int` / `long` member only: an
 *   optional sign and decimal digits (any Unicode decimal digit, as `Character.digit`), nothing else. A boxed
 *   `Integer` / `Long` member refuses strings (google-http-client: "number field formatted as a JSON string must use
 *   the @JsonString annotation").
 */
const DECIMAL_DIGIT = /^\p{Nd}$/u;

/** `Character.digit(c, 10)` for one UTF-16 code unit: its value, or -1. */
function decimalDigit(c: number): number {
  if (c >= 48 && c <= 57) return c - 48;
  if (!DECIMAL_DIGIT.test(String.fromCharCode(c))) return -1;
  // Unicode decimal digits come in contiguous runs of ten, from zero to nine.
  let k = 0;
  while (DECIMAL_DIGIT.test(String.fromCharCode(c - k - 1))) k++;
  return k % 10;
}

/** `Integer.valueOf` / `Long.valueOf` (radix 10) within [min, max], or undefined where Java throws. */
function javaValueOf(s: string, min: bigint, max: bigint): bigint | undefined {
  const neg = s[0] === "-";
  let i = neg || s[0] === "+" ? 1 : 0;
  if (i === s.length) return undefined;
  let n = 0n;
  for (; i < s.length; i++) {
    const d = decimalDigit(s.charCodeAt(i));
    if (d < 0) return undefined;
    n = n * 10n + BigInt(d);
    if (n > max + 1n) return undefined;
  }
  const v = neg ? -n : n;
  return v < min || v > max ? undefined : v;
}

function readInteger(v: JsonValue, path: string, min: bigint, max: bigint, fromString: boolean): bigint {
  let r: bigint | undefined;
  if (v instanceof JsonNumber) {
    if (INTEGER_TOKEN.test(v.text)) {
      // A longer token is out of range: refuse it before BigInt, which is quadratic in the digit count.
      if (v.text.length > MAX_INTEGER_TOKEN) throw bad(path);
      r = BigInt(v.text);
    } else {
      const d = Number(v.text);
      if (!(d >= Number(min) && d <= Number(max))) throw bad(path);
      // (long) 2^63 is Long.MAX_VALUE: Number(LONG_MAX) rounds up to 2^63.
      r = BigInt(Math.trunc(d));
      if (r > max) r = max;
    }
  } else if (typeof v === "string" && fromString) r = javaValueOf(v, min, max);
  if (r === undefined || r < min || r > max) throw bad(path);
  return r;
}

function readInt(v: JsonValue, path: string, fromString: boolean): number {
  return Number(readInteger(v, path, BigInt(INT_MIN), BigInt(INT_MAX), fromString));
}

function readLong(v: JsonValue, path: string, fromString: boolean): bigint {
  return readInteger(v, path, LONG_MIN, LONG_MAX, fromString);
}

/** A JSON boolean, or a string by `Boolean.valueOf`: true when it equals "true" ignoring case, false otherwise. */
function readBool(v: JsonValue, path: string): boolean {
  if (typeof v === "boolean") return v;
  if (typeof v === "string") return /^true$/i.test(v);
  throw bad(path);
}

const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})(?:[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?([Zz]|([+-])(\d{2}):(\d{2}))?)?$/;

/**
 * RFC 3339 as google-http-client reads it (`DateTime.parseRfc3339`): `T` or `t` only; a zone only after a
 * time; a date alone, and a date-time without a zone, are UTC; out-of-range fields roll over as in a lenient
 * `GregorianCalendar` (`02-30` is `03-02`, `24:00` is the next day). A fraction is a fraction of a second, truncated
 * to milliseconds (`.1` is 100 ms, as google-http-client 1.47.1 reads it; older versions such as 1.19 read the digits
 * as milliseconds). Unlike Java, more than 9 fraction digits are read (1.47.1 refuses them: README D-fraction), and
 * the calendar is proleptic Gregorian (README D-calendar).
 *
 * Every year 0000-9999 is read, as Java reads it, also when a zone offset moves the instant across 0001 or 9999. Such
 * a date has no RFC 3339 form, so {@link formatDate} refuses to write it back (TypeError, nothing sent): deliberate,
 * as refusing it here would fail the whole read for one date (README, "requests refused locally").
 * @internal
 */
export function parseDate(text: string, path = "date"): Date {
  const m = RFC3339.exec(text);
  if (!m) throw bad(path);
  const [, y, mo, d, h, mi, s, frac, , sign, zh, zm] = m;
  const ms = frac ? Number((frac + "00").slice(0, 3)) : 0;
  const date = new Date(0);
  // setUTCFullYear, not Date.UTC: Date.UTC maps the years 0-99 to 1900-1999.
  date.setUTCFullYear(Number(y), Number(mo) - 1, Number(d));
  date.setUTCHours(Number(h ?? 0), Number(mi ?? 0), Number(s ?? 0), ms);
  let t = date.getTime();
  if (sign) t -= (sign === "+" ? 1 : -1) * (Number(zh) * 60 + Number(zm)) * 60_000;
  return new Date(t);
}

/** The Java enum type and known values of a member Java types as an enum. */
interface EnumMember {
  readonly type: string;
  readonly values: readonly string[];
}

/**
 * Every member Java types as an enum, by member name (no member name has two Java enum types), plus `abandonCode`, the
 * abandon call's argument. `statusReasonCode` is not here: Java's type is the `ApplicationStatusCode` interface, so any
 * value can be written; reads check it by status.
 */
const ENUMS: Readonly<Record<string, EnumMember>> = Object.freeze({
  abandonCode: { type: "ApplicationAbandonCode", values: E.ApplicationAbandonCode },
  accountLockStatus: { type: "AccountLockStatus", values: E.AccountLockStatus },
  allowedUpdates: { type: "AccountLockAllowedUpdates", values: E.AccountLockAllowedUpdates },
  applicationStatus: { type: "ApplicationStatus", values: E.ApplicationStatus },
  bankIdCodeType: { type: "BankIdCodeType", values: E.BankIdCodeType },
  creditApprovalStatus: { type: "CreditApprovalStatus", values: E.CreditApprovalStatus },
  dataReportingFrequency: { type: "DataReportingFrequency", values: E.DataReportingFrequency },
  loanStatus: { type: "LoanStatus", values: E.LoanStatus },
  offerStatus: { type: "OfferStatus", values: E.OfferStatus },
  offerType: { type: "OfferType", values: E.OfferType },
  rejectionCategory: { type: "ApplicationRejectionCategory", values: E.ApplicationRejectionCategory },
  repaymentStatus: { type: "RepaymentStatus", values: E.RepaymentStatus },
  termUnit: { type: "TermUnit", values: E.TermUnit },
});

/** The table entry of `member` (an own entry only, never an Object.prototype name); an Error for any other name. */
function enumOf(member: string): EnumMember {
  if (!Object.hasOwn(ENUMS, member)) throw new Error(`No enum table for member ${member}`);
  return ENUMS[member]!;
}

/**
 * A value the caller writes into a member (or passes as an argument) that Java types as an enum must be one the SDK
 * knows, else a TypeError before any request: in Java such a value cannot be expressed (javac), so it is never sent.
 * `member` names the enum as in {@link ENUMS} (`abandonCode`: ApplicationAbandonCode); any other name is an Error (a
 * caller bug in the SDK), except `statusReasonCode`, which is not checked (Java's type is an interface). Members Java
 * types as String (the term units of offers, applications, credit approvals and loans) are not enum members. Reads
 * stay open (README D-enum).
 * @internal
 */
export function requireKnownEnumArgument(member: string, value: unknown, path: string): void {
  if (member === "statusReasonCode") return;
  const e = enumOf(member);
  if (typeof value === "string" && e.values.includes(value)) return;
  const v = typeof value === "string" ? `"${shown(value)}"` : typeof value;
  throw new TypeError(
    `${path} is ${v}, which is not one of the ${e.type} values this SDK knows (${e.values.join(", ")}); Java's type is the enum ${e.type}`,
  );
}

function knownEnum(member: string, value: string, owner: Model, parent: Model | undefined): boolean {
  if (member !== "statusReasonCode") return enumOf(member).values.includes(value);
  // Java maps it by status (ApplicationDetailsMapperImpl): an abandon code, or a rejection code of the category.
  if (parent?.applicationStatus === "ABANDONED") return (E.ApplicationAbandonCode as readonly string[]).includes(value);
  const category = owner.rejectionCategory;
  const byCategory = E.ApplicationRejectionCode as Readonly<Record<string, readonly string[]>>;
  const codes = typeof category === "string" && Object.hasOwn(byCategory, category) ? byCategory[category] : undefined;
  return codes === undefined || codes.includes(value);
}

/**
 * Throws LPGInvalidResponseError when a decoded model holds, anywhere below it, an enum value the SDK does not know.
 * The client's read-modify-write helpers call it on their GET result, before any write: Java throws
 * IllegalArgumentException on such a GET, so it never writes the value back. Plain reads still return unknown values
 * (README D-enum).
 * @internal
 */
export function requireKnownEnums<T extends object>(model: T, name: SchemaName, path: string = name): T {
  walkEnums(model as Model, name, path, undefined);
  return model;
}

function walkEnums(m: Model, name: SchemaName, path: string, parent: Model | undefined): void {
  const check = (member: string, value: unknown, at: string): void => {
    if (typeof value === "string" && !knownEnum(member, value, m, parent)) {
      throw new LPGInvalidResponseError(
        `Invalid response: ${at} is "${shown(value)}", a value this SDK does not know, so it does not write the object back (Java refuses it on the GET)`,
      );
    }
  };
  for (const f of schema(name).fields) {
    const v = m[f.name];
    if (v === undefined || v === null) continue;
    const t = f.type;
    const at = `${path}.${f.name}`;
    if (t === "enum") check(f.name, v, at);
    else if (typeof t === "object" && "obj" in t) walkEnums(v as Model, t.obj as SchemaName, at, m);
    else if (typeof t === "object" && Array.isArray(v)) {
      // The schema's lists hold enums or objects (schema.ts).
      const item = t.list;
      v.forEach((x: unknown, i) => {
        if (x === undefined || x === null) return;
        if (item === "enum") check(f.name, x, `${at}[${i}]`);
        else walkEnums(x as Model, (item as { obj: SchemaName }).obj, `${at}[${i}]`, m);
      });
    }
  }
}
