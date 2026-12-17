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
 * Test hook (not public API; Java has only the endpoint enum): `lpg[TEST_BASE_URL]` replaces the endpoint's base URL
 * with a loopback gateway (`http(s)://127.0.0.1|[::1]|localhost[:port][/path]`), for tests that run the client against a
 * local fake gateway. Nothing but a loopback URL is accepted. The endpoint still sets the SigV4 region and whether the
 * test routes (`/test/...`) are allowed. Only the source has it: the published build (dist/) compiles
 * base-url-override.published.ts in this file's place, which ignores the key (scripts/build.mjs).
 */
import { rawPath } from "../aws/signer.js";
import { LOOPBACK_HOSTS } from "../http/transport.js";
import { brand, readBrand } from "../util/brand.js";

/** The key of the hook in `lpg`. @internal */
export const TEST_BASE_URL = brand("testBaseUrl");

/** Removes trailing slashes in linear time. */
function trimSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end--;
  return s.slice(0, end);
}

/**
 * The hook's base URL in `lpg` without trailing slashes, or undefined when it is not set.
 * @throws TypeError when it is set to anything but a loopback http(s) URL with a plain path
 * @internal
 */
export function baseUrlOverride(lpg: object): string | undefined {
  const baseUrl = readBrand(lpg, TEST_BASE_URL);
  if (baseUrl === undefined) return undefined;
  const u = typeof baseUrl === "string" && URL.canParse(baseUrl) ? new URL(baseUrl) : undefined;
  const base = typeof baseUrl === "string" ? trimSlashes(baseUrl) : "";
  // The raw path must be what fetch sends (no dot segments, nothing WHATWG re-escapes), or the SigV4 signature breaks.
  if (
    !u ||
    !/^https?:$/.test(u.protocol) ||
    !LOOPBACK_HOSTS.has(u.hostname) ||
    u.username ||
    u.password ||
    /[?#]/.test(base) ||
    rawPath(base) !== (trimSlashes(u.pathname) || "/")
  ) {
    throw new TypeError(
      "the test base URL must be http(s)://127.0.0.1, [::1] or localhost, with an optional port and plain path",
    );
  }
  return base;
}
