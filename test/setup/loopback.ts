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
 * Loopback (127.0.0.1) servers and a refusing proxy for tests. Each is closed, with its connections, after the test
 * that opened it.
 */
import { createServer, type IncomingHttpHeaders, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach } from "vitest";

const open: Server[] = [];
afterEach(async () => {
  await Promise.all(
    open.splice(0).map((s) => {
      s.closeAllConnections();
      return new Promise((done) => s.close(done));
    }),
  );
});

/** Starts `server` on 127.0.0.1 (a free port) and returns the port. */
export async function listen(server: Server): Promise<number> {
  open.push(server);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return (server.address() as AddressInfo).port;
}

/** An HTTP server on 127.0.0.1 answering with `handler`; returns its base URL (`http://127.0.0.1:<port>`). */
export async function serve(handler: RequestListener): Promise<string> {
  return `http://127.0.0.1:${await listen(createServer(handler))}`;
}

/**
 * A port nothing listens on: bound, then closed. Another socket (of any process, this one included) would have to
 * bind that exact port before the test connects to it, so take it after the test's own servers are listening.
 */
export async function closedPort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
  const { port } = s.address() as AddressInfo;
  await new Promise((done) => s.close(done));
  return port;
}

/**
 * An HTTP proxy on 127.0.0.1 that answers every CONNECT with `status`, or with `"close"` closes the connection without
 * an answer, `delayMs` after the CONNECT arrived; `connects` records each target and headers.
 */
export async function refusingProxy(
  status: number | "close" = 403,
  delayMs = 0,
): Promise<{ url: string; connects: { target: string; headers: IncomingHttpHeaders }[] }> {
  const connects: { target: string; headers: IncomingHttpHeaders }[] = [];
  const proxy = createServer();
  proxy.on("connect", (req, socket) => {
    connects.push({ target: req.url!, headers: req.headers });
    setTimeout(
      () => socket.end(status === "close" ? undefined : `HTTP/1.1 ${status} Refused\r\ncontent-length: 0\r\n\r\n`),
      delayMs,
    );
  });
  return { url: `http://127.0.0.1:${await listen(proxy)}`, connects };
}
