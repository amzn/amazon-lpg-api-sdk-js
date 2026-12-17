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
 * Redaction of the credential material API Gateway, AWS STS or a proxy quotes back in an error text, e.g. a
 * signature-mismatch 403 (the canonical request and the string to sign): used for error messages, never for `body`.
 * Scope: the text and JSON forms they quote (one level of JSON escaping), including JSON arrays and comma-joined
 * values; doubly escaped JSON is not covered.
 */

const DASH = String.raw`(?:-|\\u002d)`;
/** An optional quote, raw or JSON-escaped: `"x-api-key":"K"`, `\"x-api-key\":\"K\"`, `x-api-key: 'K'`. */
const QUOTE = String.raw`(?:\\?["'])?`;
/**
 * `:`, `=` or `=>` (as Ruby's `inspect` and Perl's Data::Dumper print a hash; PHP's `var_export`, which prints a value
 * as a nested `array (0 => '...')`, is not covered), raw or JSON-escaped (`\u003a`, and `\u003d` / `\u003e` as JSON
 * writers that escape `=` and `>` write them). An `=` followed by `>` is always read as `=>`.
 */
const SEP = String.raw`(?::|\\u003a|(?:=|\\u003d)(?:>|\\u003e|(?!>|\\u003e)))`;
/** The separator after a key that ends a quoted value list (`"K1","b":1`, `"K1", "b" => 1`): `:` or `=>`. */
const KEY_SEP = String.raw`(?::|\\u003a|(?:=|\\u003d)(?:>|\\u003e))`;
/**
 * Blanks and line breaks between a separator and its value, raw or JSON-escaped (`\n`, `\r`, `\t`). So an empty
 * value hides the first token of the next line instead (more is hidden, nothing leaks).
 */
const GAP = String.raw`(?:[ \t\r\n]|\\[nrt])*`;
/**
 * The credential names with their separator. With `capture`, a named group tells the kind of value that follows (a
 * key of {@link VALUE}): `quoted` (a header value after an opening quote, also inside JSON arrays:
 * `"x-api-key":["K"]`), `auth` (an `Authorization` or `Proxy-Authorization` value other than SigV4's), `authList`
 * (such a value as a JSON array) or `signing` (`Credential=`/`Signature=`); none, an unquoted header value.
 */
function names(capture: boolean): string {
  const group = (name: string, re: string) => (capture ? `(?<${name}>${re})` : `(?:${re})`);
  const name = String.raw`x${DASH}api${DASH}key|x${DASH}amz${DASH}security${DASH}token`;
  const openQuote = group("quoted", String.raw`\\?["']`);
  const header = String.raw`(?:${name})${QUOTE}[ \t]*${SEP}${GAP}(?:\[${GAP}){0,4}${openQuote}?`;
  // A whole, well-formed SigV4 value (`AWS4-HMAC-SHA256 Credential=..., SignedHeaders=..., Signature=<hex>`) is left
  // to the Credential= and Signature= rules, so SignedHeaders stays readable; anything else is redacted whole. After
  // the signature only the end of the line or text, a closing quote before JSON punctuation, or `,`/`&` before the
  // next `name:` / `name=` may follow.
  const eq = String.raw`(?:=|\\u003d)`;
  const credential = String.raw`Credential${eq}(?:[\w.-]|\\?\/)+,[ \t]*`;
  const signedHeaders = String.raw`SignedHeaders${eq}[\w;.-]+,[ \t]*`;
  const afterSignature = String.raw`[\r\n]|\\[nr]|$|\\?["'](?=${GAP}(?:[,}\]:]|$))|[,&][ \t]*[\w-]+(?:[:=]|\\u003[ad])`;
  const signature = String.raw`Signature${eq}[0-9a-f]+(?=[ \t]*(?:${afterSignature}))`;
  const sigV4 = String.raw`${GAP}${QUOTE}AWS4-HMAC-SHA256[ \t]+${credential}${signedHeaders}`;
  const notSigV4 = group("auth", `(?!${sigV4}${signature})`);
  const openList = group("authList", String.raw`\[`);
  const auth = String.raw`(?:proxy${DASH})?authorization${QUOTE}[ \t]*${SEP}${notSigV4}${GAP}(?:${openList})?`;
  const signing = String.raw`${group("signing", "Credential|Signature")}(?:=|\\u003d)`;
  return `${header}|${auth}|${signing}`;
}
/** The names whose values are redacted, with separator and optional quotes (groups: see {@link names}). */
const NAME = new RegExp(names(true), "gi");
/** Not followed by (blanks and) the next credential name: a `,` or `&` that is followed by one ends a header value. */
const NEXT = String.raw`(?![ \t]*(?:X${DASH}Amz${DASH})?(?:${names(false)}))`;
/**
 * Up to 1024 pieces of a header value (bounded, so the regex stack is too): runs of value characters, and these
 * characters, which an API key may also hold (the client accepts any visible ASCII):
 * - a `,` (and the blanks after it) that does not start the next credential name: SigV4 and HTTP join a repeated
 *   header's values with `,` or `, `;
 * - an `&` that does not start the next credential name nor an `&X-Amz-...=` query parameter (the ones a presigned
 *   URL holds next to its X-Amz-Security-Token), so `x-api-key=K&b=1` hides `&b=1` too: an unclear end hides more
 *   rather than less, and a JSON writer that also escapes `&` (as `\u0026`) runs on to the end of the escaped query;
 * - a backslash, unless it starts `\n`, `\r` or `\t` (lower case: a JSON-escaped line break or tab) or an escaped
 *   quote; `\\` is read as one pair, so `\\n` does not end the value; this also covers the JSON escapes `\/` and
 *   `\uXXXX` (`\N`, `\R` and `\T` are stepped over apart, see {@link valueEnd});
 * - a quote, raw or escaped, followed by anything but whitespace, a quote, a backslash or one of `&,:;)]}>`, and not
 *   by the next credential name: `abc'K` and `abc\"K` are one value, while `"K",` and `"K"}` end at the quote.
 * So a key is hidden whole unless it holds `\n`, `\r` or `\t` as text, `&X-Amz-<name>=`, or a quote
 * followed by whitespace, a quote, a backslash or one of `&,:;)]}>`: such text cannot be told from the end of a value,
 * so the rest of the key is shown.
 */
const HEADER_PIECES = [
  String.raw`,${NEXT}[ \t]*`,
  String.raw`&(?!X${DASH}Amz${DASH}[\w.~-]+(?:=|\\u003d))${NEXT}`,
  String.raw`\\\\|\\(?![nrt"'])`,
  String.raw`\\?["']${NEXT}(?=[^\s"'\\&,:;)\]}>])`,
].join("|");
const HEADER_VALUE = new RegExp(String.raw`(?:[^\s\\'"&,]+|${HEADER_PIECES}){1,1024}`, "iy");
/**
 * A closing quote, a comma and an opening quote (across the brackets of nested arrays), unless the quoted text after it
 * is a key (followed by `:` or `=>`).
 */
const NOT_A_KEY = String.raw`(?![^"'\\]*\\?["'][ \t]*${KEY_SEP})`;
const NEXT_QUOTED = String.raw`\\?["']${GAP}(?:\]${GAP}){0,4},${GAP}(?:\[${GAP}){0,4}\\?["']${NOT_A_KEY}`;
/**
 * A header value after an opening quote: it may hold blanks, and runs on over `"K1","K2"` (a JSON array, or quoted
 * values joined with commas) unless the next quoted text is a JSON key (`"K1","b":1` ends at `K1`).
 */
const QUOTED_VALUE = new RegExp(String.raw`(?:[^\r\n\\'"&,]+|${HEADER_PIECES}|${NEXT_QUOTED}){1,1024}`, "iy");
/**
 * An `Authorization` value that is not a JSON array: the rest of the line (up to a raw or JSON-escaped line break),
 * quotes included, so every parameter of a scheme such as Digest is hidden. In one-line JSON, a string value hides
 * everything after the name. JSON escapes are read in pairs, so an escaped backslash before `n` does not end the
 * value.
 */
const AUTH_VALUE = /(?:[^\r\n\\]+|\\[^nr\r\n]){1,1024}/y;
/**
 * The values of an `Authorization` JSON array, across lines, up to the `]` that closes it: one followed (after blanks
 * and line breaks) by `}`, the end of the text, or `,` and the next key (followed by `:` or `=>`). A `]` inside a value
 * (`uri="[::1]:443"`) or between nested arrays does not end it; with no such `]`, the rest of the text is hidden.
 */
const LIST_END = String.raw`\](?=${GAP}(?:\}|$|,${GAP}\\?["'][^"'\\]*\\?["']${GAP}${KEY_SEP}))`;
const AUTH_LIST_VALUE = new RegExp(String.raw`(?:[^\]]+|(?!${LIST_END})\]){1,1024}`, "y");
const SIGNING_VALUE = /(?:[^\s\\'"&,]+|\\\/|\\u[0-9a-fA-F]{4}){1,1024}/y;

/** What a redacted value becomes. */
const REDACTED = "[REDACTED]";
/** The value grammar per kind of name: the named groups of {@link names}, and `header` for none. */
const VALUE = {
  header: HEADER_VALUE,
  quoted: QUOTED_VALUE,
  auth: AUTH_VALUE,
  authList: AUTH_LIST_VALUE,
  signing: SIGNING_VALUE,
} as const;
type Kind = keyof typeof VALUE;
/** Checked in this order: `authList` is set together with `auth`. */
const GROUPS = ["quoted", "authList", "auth", "signing"] as const satisfies readonly Kind[];

/** The kind of value a NAME match introduces. */
function kindOf(m: RegExpExecArray): Kind {
  return GROUPS.find((g) => m.groups?.[g] !== undefined) ?? "header";
}

/**
 * `\N`, `\R` or `\T`: not a JSON escape, so part of a value. Matched case-sensitively, apart from the header value
 * grammars, which ignore case (for the credential names they look ahead for) and so stop at it as at `\n`.
 */
const UPPER_ESCAPE = /\\[NRT]/y;

/** The end of the value that starts at `start`. */
function valueEnd(text: string, start: number, value: RegExp): number {
  let end = start;
  for (;;) {
    value.lastIndex = end;
    if (value.test(text)) {
      end = value.lastIndex;
      continue;
    }
    UPPER_ESCAPE.lastIndex = end;
    if (!UPPER_ESCAPE.test(text)) return end;
    end = UPPER_ESCAPE.lastIndex;
  }
}

/**
 * What may follow `[REDACTED]` inside a value that was redacted already: backslashes, quotes, closing brackets, `>`,
 * `,`, `;` and whitespace, which a first pass leaves after the redaction (the start of an escape, the end of a quoted
 * or bracketed value). Never a letter, digit or other character a credential holds; a value of only these characters
 * after `[REDACTED]` (`[REDACTED]);`) is kept as it is.
 */
const ONLY_ESCAPES_AND_CLOSERS = /^[\\"'\])}>,;\s]*$/;
/**
 * {@link ONLY_ESCAPES_AND_CLOSERS}, read as escape pairs, up to a line break as printable (util/printable.ts) escapes
 * it, `\u000a` or `\u000d` (not `\\u000a`, an escaped backslash). After `[REDACTED]`, such a line break ends every
 * value but an Authorization list where a raw one does (a list runs on over lines). So redacting, escaping with
 * printable and redacting again, as an STS failure becomes an LPGCredentialsError, leaves
 * `Proxy-Authorization: [REDACTED]\u000aHost: sts` as it is.
 */
const CLOSERS_THEN_ESCAPED_LINE_BREAK = /^(?:\\[\\"']|["'\])}>,;\s])*\\u000[ad]/i;
/** An escaped line break (see {@link CLOSERS_THEN_ESCAPED_LINE_BREAK}) right at `lastIndex`. */
const ESCAPED_LINE_BREAK = /\\u000[ad]/iy;

/**
 * Whether a name's value is `[REDACTED]`, as this function writes it: by the value rule of the name's kind, the value
 * ends right after it or goes on only with {@link ONLY_ESCAPES_AND_CLOSERS}. Then the text was redacted already and
 * is left as it is, so redacting twice (an error message built from redacted text, then redacted again by the error's
 * constructor) gives the same text, while a value that only starts with `[REDACTED]` (`[REDACTED]!K`) is redacted.
 * `nameAt` is where the name starts and `valueAt` where its value starts; the search for `[REDACTED]` walks back from
 * `valueAt` over the `[` and blanks the name's pattern took (a list's opening `[` may be the one of `[REDACTED]`).
 * `measure(at, kind)` is valueEnd for that kind, with the caller's cache.
 */
function alreadyRedacted(
  text: string,
  nameAt: number,
  valueAt: number,
  kind: Kind,
  measure: (at: number, kind: Kind) => number,
): boolean {
  let at = valueAt;
  while (at > nameAt && (text[at - 1] === "[" || text[at - 1] === " " || text[at - 1] === "\t")) at--;
  for (; at <= valueAt; at++) {
    if (text.startsWith(REDACTED, at)) {
      const after = at + REDACTED.length;
      // An Authorization list's `[` may be the one of a whole Authorization value redacted as `[REDACTED]`.
      const rest = text.slice(after, measure(after, kind));
      if (ONLY_ESCAPES_AND_CLOSERS.test(rest)) return true;
      if (kind !== "authList") return CLOSERS_THEN_ESCAPED_LINE_BREAK.test(rest);
      ESCAPED_LINE_BREAK.lastIndex = after;
      return measure(after, "auth") === after || ESCAPED_LINE_BREAK.test(text);
    }
  }
  return false;
}

/**
 * Redacts the values of `x-api-key` and `x-amz-security-token` (as `name:` header lines, `name=` query parameters, or
 * quoted JSON keys and values such as `"x-api-key":"K"`, `x-api-key: "K"`, `'x-api-key' => 'K'` and
 * `"x-api-key":["K1","K2"]`; an unquoted value runs up to whitespace, a closing quote, a JSON-escaped line break or
 * tab, the next `&X-Amz-...=` or the next credential name (see {@link HEADER_PIECES}), a quoted one up to its closing
 * quote, over comma-joined quoted values), of `Authorization` and `Proxy-Authorization` (`Basic`, `Bearer`, `Digest` or
 * any value but a well-formed SigV4 one: the rest of the line, or a JSON array to its closing `]`), and of
 * `Credential=` and `Signature=` (`X-Amz-` forms included; up to `,` or `&` too). Every name is redacted, also one
 * inside another's value; overlapping redactions merge. Works on raw and on JSON-escaped text (`\n`, `\/`, `\uXXXX`,
 * including `\u003a`, `\u003d` and `\u003e` for the separators). Redacting its own output gives the same text (see
 * alreadyRedacted), except where a name inside another's value extended a redaction: a second pass may then hide more,
 * never less. Linear time (a value inside an already measured value
 * of its kind ends where that one ends), constant stack, any size.
 * @internal
 */
export function redactCredentials(text: string): string {
  let out = "";
  let last = 0;
  let from = -1; // the redaction being built: text[from, to)
  let to = 0;
  // Per kind: the end of the last measured value.
  const ends: Record<Kind, number> = { header: -1, quoted: -1, auth: -1, authList: -1, signing: -1 };
  // The same, for the values alreadyRedacted measures right after the `]` of a `[REDACTED]`: such a position inside a
  // value measured before (of the same kind) is that value's end or inside it, so the value ends where that one ends.
  const redactedEnds: Record<Kind, number> = { header: -1, quoted: -1, auth: -1, authList: -1, signing: -1 };
  const measure = (at: number, kind: Kind): number =>
    at > redactedEnds[kind] ? (redactedEnds[kind] = valueEnd(text, at, VALUE[kind])) : redactedEnds[kind];
  NAME.lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = NAME.exec(text)) !== null;) {
    const start = m.index + m[0].length;
    const k = kindOf(m);
    if (alreadyRedacted(text, m.index, start, k, measure)) continue;
    if (start > ends[k]) ends[k] = valueEnd(text, start, VALUE[k]);
    if (m.index < to) {
      to = Math.max(to, ends[k]);
    } else {
      if (from >= 0) out += text.slice(last, from) + REDACTED;
      [last, from, to] = [to, start, ends[k]];
    }
  }
  return from < 0 ? text : out + text.slice(last, from) + REDACTED + text.slice(to);
}
