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
 * Test keys, made fresh in each test process (no private key is stored in the package): RSA and EC pairs as
 * KeyObjects and as PEM (PKCS#8 private, SPKI public), SecurityKey and provider builders, and the public test keys of
 * test/vectors/keys.json with what the Java SDK derives from them.
 */
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import type { KeyType, SecurityKey, SecurityKeyProvider } from "../../src/keys/keys.js";
import { readVectors } from "./vectors.js";

export interface TestPair {
  publicKey: KeyObject;
  privateKey: KeyObject;
  publicPem: string;
  privatePem: string;
}

function pair({ publicKey, privateKey }: { publicKey: KeyObject; privateKey: KeyObject }): TestPair {
  return {
    publicKey,
    privateKey,
    publicPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privatePem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

export const rsaPair = (modulusLength = 2048): TestPair => pair(generateKeyPairSync("rsa", { modulusLength }));
export const ecPair = (): TestPair => pair(generateKeyPairSync("ec", { namedCurve: "P-256" }));

/** The `type` half of `p` as a SecurityKey with key ID `keyId`. */
export function securityKey(keyId: string, p: TestPair, type: KeyType): SecurityKey {
  return { keyId, type, key: type === "public" ? p.publicKey : p.privateKey };
}

/** A provider holding `keys` by key ID (any type); `undefined` for any other key ID. */
export function holding(...keys: SecurityKey[]): SecurityKeyProvider {
  return { getKeyById: async (kid) => keys.find((k) => k.keyId === kid) };
}

/** A Java exception (class, message) as recorded. */
export interface JavaFailure {
  error: string;
  message: string;
}

/** keys.json `keys`: a public PEM and what the Java SDK derives from it, or what it throws. */
export interface JavaPublicKey {
  name: string;
  publicPem: string;
  java: { kid: string; derB64: string } | JavaFailure;
  ts?: JavaFailure;
  why?: string;
}

/** A lookup outcome: the key ID and the public test key found, nothing (null), or Java's failure and the TS one. */
export interface LookupResult {
  java: { kid: string; key: string } | (JavaFailure & { suppressed?: number }) | null;
  ts?: (JavaFailure & { causes?: number }) | { code: string };
  why?: string;
}

/** test/vectors/keys.json, typed once. */
export interface KeysVectors {
  keys: JavaPublicKey[];
  md5: { dataB64: string; java: string }[];
  sizeLimit: {
    pem: string;
    bytes: number;
    loneSurrogate: boolean;
    java: { kid: string } | JavaFailure;
    ts?: JavaFailure;
  }[];
  providers: {
    name: string;
    providers: ({ kind: "string"; pem: string; kid?: string } | null)[];
    composite: boolean;
    lookups: { keyId: string | null; type: KeyType }[];
    results: LookupResult[];
  }[];
  fileProviders: {
    name: string;
    file: string;
    pem: string | null;
    bytes?: number;
    kid?: string;
    lookups: { keyId: string | null; type: KeyType }[];
    results: LookupResult[];
  }[];
}

export const KEYS = readVectors<KeysVectors>("keys.json");
export const JAVA_KEYS = KEYS.keys;

/** A public test key's PEM by name (`amazon-signing`, `partner-encryption`, `rsa1024`, ...). */
export function javaPublicPem(name: string): string {
  return javaKey(name).publicPem;
}

/** A public test key's row by name. */
export function javaKey(name: string): JavaPublicKey {
  const k = JAVA_KEYS.find((x) => x.name === name);
  if (!k) throw new Error(`no public test key ${name}`);
  return k;
}
