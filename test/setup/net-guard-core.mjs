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
 * The loopback-only network guard, plain ESM so that child processes can load it too (`node --import <this file>`).
 * Refuses fetch, node:net/tls sockets (so http/https too) and dns.lookup for any host other than 127.0.0.1 or ::1,
 * and every other DNS query (resolve*, reverse, lookupService, Resolver) outright. Appends one line per blocked
 * attempt to $NET_GUARD_LOG. Functions in `blocked.listeners` receive each attempt (net-guard.ts uses this to fail the
 * running test). test/build-tooling.test.ts checks it.
 */
import { appendFileSync } from "node:fs";
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { promisify } from "node:util";

const LOOPBACK = new Set(["127.0.0.1", "::1"]);
export const blocked = { listeners: [] };
// Read once at load: a test that replaces or clears process.env cannot lose the run-level count.
const LOG = process.env.NET_GUARD_LOG;

/** The error a refused attempt fails with (code ENETGUARD, like a DNS failure for the code under test). */
function guardError(what) {
  return Object.assign(new Error(`net-guard: ${what}`), { code: "ENETGUARD" });
}

function record(kind, host) {
  const line = `NET-GUARD blocked ${kind} to ${host}`;
  for (const l of blocked.listeners) l(line);
  process.stderr.write(line + "\n");
  if (LOG) appendFileSync(LOG, line + "\n");
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  // URL.hostname writes the IPv6 loopback as "[::1]"; sockets and DNS get "::1".
  if (!LOOPBACK.has(url.hostname.replace(/^\[(.*)\]$/, "$1"))) {
    record("fetch", url.host);
    throw new TypeError("fetch failed", { cause: guardError(`${url.host} blocked`) });
  }
  return realFetch(input, init);
};

/** The host a Socket#connect call goes to; undefined for a Unix socket. A TCP connect without a host goes to localhost. */
function connectHost(args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (typeof first === "object" && first !== null) {
    // connect({ path }): IPC, and Node then ignores host and port. Node tests `!!path`, so an empty path is TCP.
    if (typeof first.path === "string" && first.path !== "") return undefined;
    if (typeof first.host === "string") return first.host; // connect({ host, port })
    return "localhost"; // connect({ port })
  }
  if (typeof args[1] === "string") return args[1]; // connect(port, host)
  if (typeof first === "number" || (typeof first === "string" && /^\d+$/.test(first))) return "localhost"; // connect(port)
  return undefined; // connect(path)
}

const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const host = connectHost(args);
  if (host !== undefined && !LOOPBACK.has(host)) {
    record("socket", host);
    process.nextTick(() => this.destroy(guardError(`${host} blocked`)));
    return this;
  }
  return realConnect.apply(this, args);
};

const realLookup = dns.lookup;
dns.lookup = function (hostname, ...rest) {
  if (!LOOPBACK.has(hostname)) {
    record("dns", hostname);
    const cb = rest[rest.length - 1];
    process.nextTick(() => cb(guardError(`lookup ${hostname} blocked`)));
    return;
  }
  return realLookup.call(dns, hostname, ...rest);
};
const realPromisesLookup = dns.promises.lookup;
dns.promises.lookup = async (hostname, ...rest) => {
  if (!LOOPBACK.has(hostname)) {
    record("dns", hostname);
    throw guardError(`lookup ${hostname} blocked`);
  }
  return realPromisesLookup.call(dns.promises, hostname, ...rest);
};
// util.promisify(dns.lookup) resolves to { address, family } like the real one.
Object.defineProperty(dns.lookup, promisify.custom, { value: (...args) => dns.promises.lookup(...args) });

// Every other DNS query goes to a DNS server, even for a loopback address: refused, whatever the name.
const QUERY = /^(resolve|reverse$|lookupService$)/;
function refuseQueries(target, promises) {
  for (const name of Object.getOwnPropertyNames(target)) {
    if (!QUERY.test(name) || typeof target[name] !== "function") continue;
    const error = (host) => guardError(`${name} ${host} blocked`);
    target[name] = promises
      ? async (host) => {
          record("dns", String(host));
          throw error(host);
        }
      : (host, ...rest) => {
          record("dns", String(host));
          const cb = rest[rest.length - 1];
          process.nextTick(() => cb(error(host)));
        };
  }
}
refuseQueries(dns, false);
refuseQueries(dns.Resolver.prototype, false);
refuseQueries(dns.promises, true);
refuseQueries(dns.promises.Resolver.prototype, true);
// ESM named imports (`import { lookup } from "node:dns"`) see the patched functions too.
syncBuiltinESMExports();
