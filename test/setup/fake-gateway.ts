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
 * A fake LPG gateway for client tests, in process: as a {@link Transport} (`lpg.transport`) or as an HTTP request
 * listener for a loopback server (with the client's test base URL). It opens each request envelope with Amazon's
 * keys, records what it saw, and answers from the routes a test set, sealing each JSON answer with Amazon's keys
 * (test/setup/amazon-side.ts, jose directly). An unknown route is a 404, as the gateway answers.
 */
import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import { LendingPartnerGatewayClient, type ClientConfig, type LpgConfig } from "../../src/client/client.js";
import type { Transport, TransportRequest, TransportResponse } from "../../src/http/transport.js";
import { StringSecurityKeyProvider } from "../../src/keys/keys.js";
import {
  KID,
  openRequest,
  parties as newParties,
  sealResponse,
  type OpenedRequest,
  type Parties,
} from "./amazon-side.js";

/**
 * One answer: a JSON payload to seal (`json`, optionally under other key IDs, e.g. a standby key's), or a raw body
 * sent as is (`raw`), with a status (default 200).
 */
export type Answer = { status?: number; headers?: Record<string, string> } & (
  { json: string; kids?: { sign?: string; encrypt?: string } } | { raw: string }
);

/** One request as the gateway saw it. */
export interface Seen {
  method: string;
  /** The path after the base URL, e.g. `/v1.1/offers/o1`. */
  path: string;
  headers: Record<string, string>;
  /** The raw body (undefined for none). */
  body: string | undefined;
  /** The opened envelope of a non-empty body. */
  opened: OpenedRequest | undefined;
}

let shared: Parties | undefined;
export const API_KEY = "partner-api-key";

/** A client method called with any arguments, as a JavaScript caller can (to test the run-time checks). */
export const callAny =
  (target: object, name: string) =>
  (...args: unknown[]) =>
    (target as Record<string, (...a: unknown[]) => Promise<unknown>>)[name](...args);
export const CREDENTIALS = { accessKeyId: "ASIATEST", secretAccessKey: "test-secret", sessionToken: "test-token" };

export class FakeGateway {
  /** The key pairs: one set per test process unless a test passes its own. */
  constructor(readonly parties: Parties = (shared ??= newParties())) {}
  readonly seen: Seen[] = [];
  readonly #routes = new Map<string, Answer[]>();

  /** Answers `method path` with `answers` in order; the last one repeats. */
  on(method: string, path: string, ...answers: Answer[]): this {
    this.#routes.set(`${method} ${path}`, answers);
    return this;
  }

  /** The gateway as the client's transport (`lpg.transport`). */
  readonly transport: Transport = async (r: TransportRequest): Promise<TransportResponse> => {
    const { pathname } = new URL(r.url);
    return this.#answer(r.method, pathname, r.headers, r.body);
  };

  /** The gateway as an HTTP request listener (for a loopback server). */
  readonly listener: RequestListener = (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = req.method === "GET" ? undefined : Buffer.concat(chunks).toString("utf8");
      const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)]));
      this.#answer(req.method ?? "", new URL(req.url ?? "/", "http://fake").pathname, headers, body).then(
        (a) => res.writeHead(a.status, a.headers).end(a.body),
        // A request the fake cannot open (a client bug) answers at once, with the reason, instead of hanging.
        (e: unknown) => res.writeHead(500, { "content-type": "text/plain" }).end(`fake gateway: ${String(e)}`),
      );
    });
  };

  /**
   * A client configuration for this gateway: the partner's keys as PEM providers, static AWS credentials, the
   * NA_BETA endpoint and this gateway as the transport; `lpg` and `config` replace parts of it.
   */
  config(lpg: Partial<LpgConfig> = {}, config: Partial<ClientConfig> = {}): ClientConfig {
    const p = this.parties;
    const pem = (pair: { publicPem: string; privatePem: string }, kid: string, half: "publicPem" | "privatePem") =>
      new StringSecurityKeyProvider(pair[half], kid);
    return {
      security: {
        amazonSigningPublicKeyProvider: pem(p.amazonSigning, KID.amazonSigning, "publicPem"),
        amazonEncryptionPublicKeyProvider: pem(p.amazonEncryption, KID.amazonEncryption, "publicPem"),
        signingPrivateKeyProvider: pem(p.partnerSigning, KID.partnerSigning, "privatePem"),
        encryptionPrivateKeyProvider: pem(p.partnerEncryption, KID.partnerEncryption, "privatePem"),
      },
      aws: { apiKey: API_KEY, credentials: CREDENTIALS },
      lpg: { endpoint: "NA_BETA", transport: this.transport, ...lpg },
      ...config,
    };
  }

  /** A client created with {@link config}. */
  client(lpg: Partial<LpgConfig> = {}, config: Partial<ClientConfig> = {}): Promise<LendingPartnerGatewayClient> {
    return LendingPartnerGatewayClient.create(this.config(lpg, config));
  }

  /** The payloads of the requests seen so far (undefined where a request had no body). */
  payloads(): unknown[] {
    return this.seen.map((s) => s.opened?.payload);
  }

  /** `METHOD path` of each request seen so far. */
  routes(): string[] {
    return this.seen.map((s) => `${s.method} ${s.path}`);
  }

  /** The JSON text the last request carried (the client writes Java's bytes: sorted members, Java ints as 0 when unset). */
  lastPayload(): string {
    const last = this.seen.at(-1)?.opened;
    if (!last) throw new Error("the last request had no payload");
    return String(last.claims.payload);
  }

  async #answer(
    method: string,
    path: string,
    headers: Record<string, string>,
    body: string | undefined,
  ): Promise<TransportResponse> {
    const opened = body ? await openRequest(body, this.parties) : undefined;
    this.seen.push({ method, path, headers, body, opened });
    const queue = this.#routes.get(`${method} ${path}`);
    if (!queue)
      return {
        status: 404,
        statusText: "Not Found",
        headers: { "content-type": "application/json" },
        body: '{"message":"Not Found"}',
      };
    const a = queue.length > 1 ? queue.shift()! : queue[0];
    const out = "json" in a ? await sealResponse(a.json, this.parties, a.kids) : a.raw;
    return {
      status: a.status ?? 200,
      statusText: "",
      headers: { "content-type": "text/plain; charset=UTF-8", ...a.headers },
      body: out,
    };
  }
}
