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
 * Setup file of the vitest config: installs the loopback-only network guard (net-guard-core.mjs) in every test worker,
 * so no test can reach or resolve LPG (beta, gamma, prod) or AWS (STS) over fetch, http(s), net/tls or DNS. Only
 * 127.0.0.1, ::1 and Unix sockets are allowed; "localhost" is refused too. Child processes do not inherit it: a test
 * whose child process could reach the network loads the guard in it (`node --import test/setup/net-guard-core.mjs`).
 * A blocked attempt:
 * - fails like a DNS failure for the code under test (fetch: TypeError "fetch failed"; socket and DNS: ENETGUARD);
 * - is appended to the counter file $NET_GUARD_LOG (net-guard-global.ts reports the total and fails the run if > 0);
 * - fails the running test in afterEach, even when the code under test swallowed the error; an attempt made outside a
 *   test (at import time, in beforeAll, or by async work an earlier test left running) fails the next test.
 */
import { afterEach, beforeEach } from "vitest";
import { blocked } from "./net-guard-core.mjs";

let blockedInTest: string[] = [];
blocked.listeners.push((l) => blockedInTest.push(l));

beforeEach(() => {
  const before = blockedInTest;
  blockedInTest = [];
  if (before.length)
    throw new Error(
      `${before.length} non-loopback network attempt(s) before this test (import time, beforeAll, or async work an earlier test left running): ${[...new Set(before)].join("; ")}`,
    );
});
afterEach(() => {
  const during = blockedInTest;
  blockedInTest = [];
  if (during.length)
    throw new Error(`${during.length} non-loopback network attempt(s): ${[...new Set(during)].join("; ")}`);
});
