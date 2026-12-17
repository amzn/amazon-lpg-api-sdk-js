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
 * The Java SDK's AWS helper classes (src/aws/classes.ts). AWSSigV4Signer against test/vectors/signer.json (the
 * signer's Java-recorded values, see test/signer.test.ts): the session token and x-amz-date it sets on the request,
 * and the suppliers read on every signature. DefaultRoleManager with an in-process STS (the AWS SDK's request
 * handler option; nothing leaves the process): one AssumeRole per role ARN and session name, then the cache.
 */
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { AWSSigV4Signer, DefaultRoleManager, type SignableRequest } from "../src/aws/classes.js";
import { LPGCredentialsError } from "../src/errors/errors.js";
import { anyArg, notNull, rejection } from "./setup/assert.js";
import { readVectors } from "./setup/vectors.js";

interface Vector {
  id: string;
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | null;
  accessKey: string;
  secret: string;
  sessionToken: string | null;
  region: string;
  service: string;
  date: string;
  expectedSignedHeaders: string;
  expectedSignature: string;
}
const VECTORS = readVectors<{ vectors: Vector[] }>("signer.json").vectors;
const request = (v: Vector): SignableRequest => ({
  method: v.method,
  url: v.url,
  headers: { ...v.headers },
  ...(v.body === null ? {} : { body: v.body }),
});

describe("AWSSigV4Signer", () => {
  it.each(VECTORS.map((v) => [v.id, v] as const))("%s: the recorded signature", async (_id, v) => {
    const signer = new AWSSigV4Signer(
      () => v.accessKey,
      () => v.secret,
      () => v.sessionToken,
      () => v.region,
    );
    const r = request(v);
    const auth = await signer.generateSignature(r, new Date(v.date), v.service);
    expect(auth).toMatch(
      new RegExp(`^AWS4-HMAC-SHA256 Credential=${v.accessKey}/\\d{8}/${v.region}/${v.service}/aws4_request, `),
    );
    expect(auth.endsWith(`SignedHeaders=${v.expectedSignedHeaders}, Signature=${v.expectedSignature}`)).toBe(true);
  });

  it("sets x-amz-security-token (when the supplier gives one) and x-amz-date on the request it signs", async () => {
    const r: SignableRequest = {
      method: "GET",
      url: "https://h.example/v1.1/offers/o",
      headers: { host: "h.example", "x-amz-date": "19700101T000000Z" },
    };
    const auth = await new AWSSigV4Signer(
      () => "AKID",
      () => "s",
      () => "tok",
      () => "us-west-2",
    ).generateSignature(r, new Date("2026-09-04T10:15:30.500Z"), "execute-api");
    expect(r.headers).toEqual({ host: "h.example", "x-amz-date": "20260904T101530Z", "x-amz-security-token": "tok" });
    expect(auth).toContain("SignedHeaders=host;x-amz-date;x-amz-security-token,");
    for (const none of [undefined, null]) {
      const plain: SignableRequest = {
        method: "POST",
        url: "https://h.example/",
        headers: { host: "h.example" },
        body: "",
      };
      const a = await new AWSSigV4Signer(
        () => "AKID",
        () => "s",
        () => none,
        () => "us-west-2",
      ).generateSignature(plain, new Date(0), "execute-api");
      expect([plain.headers["x-amz-security-token"], a.includes("x-amz-security-token")]).toEqual([undefined, false]);
    }
  });

  it("reads the suppliers on every signature (rotating credentials)", async () => {
    let n = 0;
    const signer = new AWSSigV4Signer(
      () => `AKID${++n}`,
      () => "s",
      () => undefined,
      () => "us-east-1",
    );
    const sign = () =>
      signer.generateSignature(
        { method: "GET", url: "https://h.example/", headers: { host: "h.example" } },
        new Date(0),
        "execute-api",
      );
    expect([(await sign()).split("/")[0], (await sign()).split("/")[0]]).toEqual([
      "AWS4-HMAC-SHA256 Credential=AKID1",
      "AWS4-HMAC-SHA256 Credential=AKID2",
    ]);
  });

  it("a content-type the caller put on the request is signed, as Java's signer signs it", async () => {
    const r: SignableRequest = {
      method: "POST",
      url: "https://h.example/v1.1/loans",
      headers: { host: "h.example", "content-type": "text/plain; charset=UTF-8" },
      body: "x",
    };
    const auth = await new AWSSigV4Signer(
      () => "AKID",
      () => "s",
      () => undefined,
      () => "us-east-1",
    ).generateSignature(r, new Date(0), "execute-api");
    expect(auth).toContain("SignedHeaders=content-type;host;x-amz-date,");
  });

  it("null arguments: Java's non-null message (the constructor refuses them up front; Java's fails on first use)", async () => {
    const f = () => "x";
    expect(() => new AWSSigV4Signer(anyArg(null), f, f, f)).toThrow(notNull("accessKeyIdSupplier"));
    expect(() => new AWSSigV4Signer(f, anyArg(undefined), f, f)).toThrow(notNull("secretKeySupplier"));
    expect(() => new AWSSigV4Signer(f, f, anyArg(null), f)).toThrow(notNull("sessionKeySupplier"));
    expect(() => new AWSSigV4Signer(f, f, f, anyArg(null))).toThrow(notNull("awsRegionSupplier"));
    const s = new AWSSigV4Signer(f, f, f, f);
    const r: SignableRequest = { method: "GET", url: "https://h.example/", headers: { host: "h.example" } };
    await expect(s.generateSignature(anyArg(null), new Date(), "execute-api")).rejects.toThrow(notNull("httpRequest"));
    await expect(s.generateSignature(r, anyArg(null), "execute-api")).rejects.toThrow(notNull("requestDate"));
    await expect(s.generateSignature(r, new Date(), anyArg(undefined))).rejects.toThrow(notNull("serviceName"));
  });
});

/** An STS stand-in for the AWS SDK client: records each AssumeRole and answers with the next access key ID. */
function inProcessSts(
  answer: (n: number) => { status: number; body: string } = (n) => ({ status: 200, body: assumed(`ASIA${n}`) }),
) {
  const calls: { hostname: string; roleArn: string | null; sessionName: string | null; auth: string }[] = [];
  const requestHandler = {
    metadata: { handlerProtocol: "http/1.1" },
    updateHttpClientConfig() {},
    httpHandlerConfigs: () => ({}),
    async handle(req: { hostname: string; headers: Record<string, string>; body?: unknown }) {
      const q = new URLSearchParams(String(req.body));
      calls.push({
        hostname: req.hostname,
        roleArn: q.get("RoleArn"),
        sessionName: q.get("RoleSessionName"),
        auth: req.headers.authorization ?? "",
      });
      const a = answer(calls.length);
      return {
        response: {
          statusCode: a.status,
          headers: { "content-type": "text/xml" },
          body: Readable.from([Buffer.from(a.body)]),
        },
      };
    },
  };
  return { calls, stsClientConfig: { requestHandler } };
}
const assumed = (ak: string, expiration = "2099-01-01T00:00:00Z") =>
  `<AssumeRoleResponse><AssumeRoleResult><Credentials><AccessKeyId>${ak}</AccessKeyId><SecretAccessKey>sts-secret</SecretAccessKey><SessionToken>sts-token</SessionToken><Expiration>${expiration}</Expiration></Credentials></AssumeRoleResult></AssumeRoleResponse>`;
const ROLE = "arn:aws:iam::123456789012:role/LPGApiInvoke";

describe("DefaultRoleManager", () => {
  it("assumes the role through the global STS endpoint, signed with the base credentials, once per role ARN and session name", async () => {
    const sts = inProcessSts();
    const rm = new DefaultRoleManager({ accessKeyId: "AKIDBASE", secretAccessKey: "base-secret" }, sts.stsClientConfig);
    const a = await rm.assumeRole(ROLE, "one");
    const b = await rm.assumeRole(ROLE, "one");
    const c = await rm.assumeRole(ROLE, "two");
    const d = await rm.assumeRole(`${ROLE}2`, "one");
    expect([a.accessKeyId, b.accessKeyId, c.accessKeyId, d.accessKeyId]).toEqual(["ASIA1", "ASIA1", "ASIA2", "ASIA3"]);
    expect(a).toMatchObject({
      secretAccessKey: "sts-secret",
      sessionToken: "sts-token",
      expiration: new Date("2099-01-01T00:00:00Z"),
    });
    expect(sts.calls.map((x) => `${x.hostname} ${x.roleArn} ${x.sessionName}`)).toEqual([
      `sts.amazonaws.com ${ROLE} one`,
      `sts.amazonaws.com ${ROLE} two`,
      `sts.amazonaws.com ${ROLE}2 one`,
    ]);
    expect(sts.calls[0].auth).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDBASE\//);
  });

  it("the cache key cannot be forged by joining the two arguments differently", async () => {
    const sts = inProcessSts();
    const rm = new DefaultRoleManager({ accessKeyId: "AKIDBASE", secretAccessKey: "s" }, sts.stsClientConfig);
    await rm.assumeRole(`${ROLE},x`, "y"); // RoleSessionName may hold a comma
    await rm.assumeRole(ROLE, "x,y");
    expect(sts.calls).toHaveLength(2);
  });

  it("base credentials may be a provider; it is called for the AssumeRole", async () => {
    let n = 0;
    const sts = inProcessSts();
    const rm = new DefaultRoleManager(
      async () => (n++, { accessKeyId: "AKIDPROVIDED", secretAccessKey: "s" }),
      sts.stsClientConfig,
    );
    await rm.assumeRole(ROLE, "s1");
    expect(n).toBeGreaterThan(0);
    expect(sts.calls[0].auth).toMatch(/Credential=AKIDPROVIDED\//);
  });

  it("refuses credentials that arrive with 60 s or less left (Java returns them): not transient, not cached", async () => {
    const soon = () => new Date(Date.now() + 30_000).toISOString();
    const sts = inProcessSts((n) => ({ status: 200, body: assumed(`ASIA${n}`, soon()) }));
    const rm = new DefaultRoleManager({ accessKeyId: "AKIDBASE", secretAccessKey: "s" }, sts.stsClientConfig);
    for (let i = 0; i < 2; i++) {
      const e = (await rejection(rm.assumeRole(ROLE, "x"))) as LPGCredentialsError;
      expect([e.constructor, e.message, e.transient]).toEqual([
        LPGCredentialsError,
        "Credentials provider returned credentials that expire in 60 s or less (or have expired)",
        false,
      ]);
    }
    expect(sts.calls).toHaveLength(2);
  });

  it("an STS refusal is an LPGCredentialsError; null arguments get Java's non-null message", async () => {
    const sts = inProcessSts(() => ({
      status: 403,
      body: "<ErrorResponse><Error><Type>Sender</Type><Code>AccessDenied</Code><Message>not allowed</Message></Error></ErrorResponse>",
    }));
    const rm = new DefaultRoleManager({ accessKeyId: "AKIDBASE", secretAccessKey: "s" }, sts.stsClientConfig);
    expect(await rejection(rm.assumeRole(ROLE, "x"))).toBeInstanceOf(LPGCredentialsError);
    await expect(rm.assumeRole(anyArg(null), "x")).rejects.toThrow(notNull("roleArn"));
    await expect(rm.assumeRole(ROLE, anyArg(undefined))).rejects.toThrow(notNull("sessionName"));
    await expect(rm.assumeRole("", "x")).rejects.toThrow(new TypeError("aws.roleArn must be a non-empty string"));
    await expect(rm.assumeRole(ROLE, anyArg(1))).rejects.toThrow(new TypeError("aws.sessionName must be a string"));
    expect(() => new DefaultRoleManager(anyArg(null))).toThrow(notNull("baseCredentials"));
  });
});
