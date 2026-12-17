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
 * The model types (src/model/models.ts), checked member by member against the Java model classes. The types exist
 * only at compile time, so the test reads the source with the TypeScript compiler API and compares every interface
 * with test/vectors/schema.json's `models` (written by reflection over the compiled Java SDK: each model class's
 * fields, their Java types, and whether a field is an enum). Types are compared as source text on purpose (whitespace
 * collapsed), so only the spellings the module uses pass (`X[]`, `Record<string, string>`, no local aliases). It uses
 * the compiler API of the `typescript` dev dependency (6.x); a TypeScript upgrade without that API needs this checker
 * ported.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { assertType, describe, expect, expectTypeOf, it } from "vitest";
import type { Decimal } from "../src/model/decimal.js";
import type { CreateOfferAsyncRequest, DecimalInput, Loan } from "../src/model/models.js";
import { schema, schemaNameList } from "../src/wire/schema.js";

const J = JSON.parse(readFileSync(join(import.meta.dirname, "vectors/schema.json"), "utf8")) as {
  models: Record<string, [field: string, type: string, isEnum: boolean][]>;
};

interface Member {
  type: string;
  optional: boolean;
  readonly: boolean;
}
interface Decl {
  exported: boolean;
  bases: string[];
  own: Map<string, Member>;
}

const file = join(import.meta.dirname, "../src/model/models.ts");
const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
const decls = new Map<string, Decl>();
const aliases = new Map<string, { type: string; exported: boolean }>();
const text = (n: ts.Node) => n.getText(source).replace(/\s+/g, " ");
const enumImports: string[] = [];
const otherImports: string[] = [];
for (const s of source.statements) {
  const exported =
    (ts.canHaveModifiers(s) ? ts.getModifiers(s) : undefined)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ??
    false;
  if (ts.isInterfaceDeclaration(s)) {
    const own = new Map<string, Member>();
    for (const m of s.members) {
      if (!ts.isPropertySignature(m) || m.type === undefined)
        throw new Error(`${s.name.text}: unexpected member ${m.getText(source)}`);
      const readonly = ts.getModifiers(m)?.some((x) => x.kind === ts.SyntaxKind.ReadonlyKeyword) ?? false;
      own.set(m.name.getText(source), { type: text(m.type), optional: m.questionToken !== undefined, readonly });
    }
    const bases = (s.heritageClauses ?? []).flatMap((h) => h.types.map((t) => t.expression.getText(source)));
    // A second declaration would merge into the first in tsc; refuse it so every member is checked once.
    if (decls.has(s.name.text)) throw new Error(`interface ${s.name.text} is declared twice`);
    decls.set(s.name.text, { exported, bases, own });
  } else if (ts.isTypeAliasDeclaration(s)) {
    aliases.set(s.name.text, { type: text(s.type), exported });
  } else if (ts.isImportDeclaration(s) && s.importClause?.isTypeOnly === true) {
    const named = s.importClause.namedBindings;
    if (named !== undefined && ts.isNamedImports(named)) {
      const from = (s.moduleSpecifier as ts.StringLiteral).text;
      for (const e of named.elements) {
        // A renamed import (`X as Y`) would hide which type it is.
        if (e.propertyName !== undefined) throw new Error(`renamed import ${e.getText(source)}`);
        (from === "./enums.js" ? enumImports : otherImports).push(`${e.name.text} from ${from}`);
      }
    }
  } else {
    // Types only: anything with run-time code (a const, function, enum, class, value import) fails here.
    throw new Error(`models.ts must hold only types: ${text(s).slice(0, 80)}`);
  }
}

/** Every member of an interface, its bases' included; a member declared again below its base is an Error. */
function members(name: string): Map<string, Member> {
  const d = decls.get(name);
  if (d === undefined) throw new Error(`no interface ${name}`);
  const inherited = new Map(d.bases.flatMap((b) => [...members(b)]));
  for (const k of d.own.keys()) if (inherited.has(k)) throw new Error(`${name}.${k} repeats a member of its base`);
  return new Map([...inherited, ...d.own]);
}

/** The TS interface for a Java model class: a nested class drops the dot (`CreateOfferAsyncRequest.OfferDetails`). */
const tsName = (javaClass: string) => javaClass.replaceAll(".", "");

const SCALAR: Record<string, string> = {
  String: "string",
  BigDecimal: "Decimal",
  Date: "Date",
  int: "number",
  Integer: "number",
  long: "bigint",
  Long: "bigint",
  Boolean: "boolean",
  "Map<String,String>": "Record<string, string>",
};

/** The TS type a Java field type maps to (models.ts header): amounts Decimal, longs bigint, dates Date. */
function expectedType(javaType: string, isEnum: boolean): string {
  const list = /^List<(.+)>$/.exec(javaType);
  if (list) return `${expectedType(list[1]!, isEnum)}[]`;
  if (isEnum) return javaType; // the enums.ts type of the same name
  if (javaType in SCALAR) return SCALAR[javaType]!;
  if (javaType in J.models) return tsName(javaType);
  throw new Error(`no TS type for Java ${javaType}`);
}

/** Bases with no Java class (Java repeats these members in each model class), exported so that the types are nameable. */
const BASES = ["ResourceCommon", "LenderDataRequestCommon", "LenderDataCommon"];
/** TS-only members, which the Java SDK 1.0.0 does not model (schema.test.ts pins the same one). */
const TS_ONLY: Record<string, Record<string, Member>> = {
  Application: { isActiveCreditApprovalPresent: { type: "boolean", optional: true, readonly: false } },
};
/**
 * Members a caller must set. Java declares no constraint, but its client calls `getOfferType().name()`,
 * `getDetails()` and `getDetails().getTermUnit().name()` in DefaultLendingPartnerGatewayClient.createOfferAsync
 * (Java SDK 1.0.0, client/impl/), so a null there is a NullPointerException before any request.
 */
const REQUIRED = [
  "CreateOfferAsyncRequest.offerType",
  "CreateOfferAsyncRequest.details",
  "CreateOfferAsyncRequestOfferDetails.termUnit",
];

describe("models: every interface against the Java model class", () => {
  it("each Java model class has an exported interface, and every other declaration is a listed base or DecimalInput", () => {
    const java = Object.keys(J.models).map(tsName);
    expect(java).toHaveLength(35);
    expect(new Set(decls.keys())).toEqual(new Set([...java, ...BASES]));
    expect([...decls].filter(([, d]) => !d.exported)).toEqual([]);
    expect([...aliases]).toEqual([["DecimalInput", { type: "Decimal | string | bigint", exported: true }]]);
  });

  it.each(Object.keys(J.models))("%s", (javaClass) => {
    const name = tsName(javaClass);
    const expected = new Map<string, Member>(
      J.models[javaClass]!.map(([f, type, isEnum]) => [
        f,
        { type: expectedType(type, isEnum), optional: !REQUIRED.includes(`${name}.${f}`), readonly: false },
      ]),
    );
    for (const [f, m] of Object.entries(TS_ONLY[name] ?? {})) {
      expect(expected.has(f), `${javaClass}.${f} is not a Java field`).toBe(false);
      expected.set(f, m);
    }
    // Order is not compared: the codec writes sorted keys, and lombok's builders take members by name. Not readonly:
    // a caller changes a returned object and sends it back.
    expect(members(name)).toEqual(expected);
  });

  it("the enum-typed members use exactly the enums.ts types this module imports; Decimal comes from decimal.ts", () => {
    const used = new Set(
      Object.values(J.models).flatMap((fields) =>
        fields.filter(([, , e]) => e).map(([, t]) => t.replace(/^List<(.+)>$/, "$1")),
      ),
    );
    expect(new Set(enumImports)).toEqual(new Set([...used].map((t) => `${t} from ./enums.js`)));
    expect(enumImports).toHaveLength(used.size);
    expect(otherImports).toEqual(["Decimal from ./decimal.js"]);
  });

  it("every model schema the codec reads (wire/schema.ts) has exactly the members of its interface", () => {
    const models = schemaNameList.filter((n) => decls.has(n));
    // VerificationKey and VerificationRequest go on the wire as their DTOs (VerificationKeyDto: an encrypted key).
    expect(
      Object.keys(J.models)
        .map(tsName)
        .filter((n) => !(models as string[]).includes(n)),
    ).toEqual(["VerificationKey", "VerificationRequest"]);
    for (const n of models) expect(new Set(schema(n).names), n).toEqual(new Set(members(n).keys()));
  });

  it("no base has a Java class of its own or a base of its own", () => {
    for (const b of BASES) {
      expect(J.models[b], b).toBeUndefined();
      expect(decls.get(b)!.bases, b).toEqual([]);
    }
  });

  it("(Java side) the required members are Java fields", () => {
    for (const r of REQUIRED) {
      const [cls, f] = r.split(".") as [string, string];
      const javaClass = Object.keys(J.models).find((c) => tsName(c) === cls)!;
      expect(
        J.models[javaClass]!.map(([n]) => n),
        r,
      ).toContain(f);
    }
  });

  it("types: required members, open enums, bigint versions, DecimalInput is Decimal.from's parameter (tsc, pretest)", () => {
    assertType<CreateOfferAsyncRequest>({ offerType: "NEW", details: { termUnit: "MONTH" } });
    // @ts-expect-error offerType is required
    assertType<CreateOfferAsyncRequest>({ details: { termUnit: "MONTH" } });
    // @ts-expect-error termUnit is required
    assertType<CreateOfferAsyncRequest>({ offerType: "NEW", details: {} });
    // @ts-expect-error TermUnit is closed (request-only)
    assertType<CreateOfferAsyncRequest>({ offerType: "NEW", details: { termUnit: "YEAR" } });
    assertType<Loan>({ loanStatus: "A_STATUS_LPG_ADDS_LATER", version: 7n });
    // @ts-expect-error the type of a Java long is bigint (the codec also takes a safe integer or an integer string)
    assertType<Loan>({ version: 7 });
    expectTypeOf<DecimalInput>().toEqualTypeOf<Parameters<typeof Decimal.from>[0]>();
  });
});
