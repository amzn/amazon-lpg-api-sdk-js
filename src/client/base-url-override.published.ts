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
 * The published build's base-url-override.ts (scripts/build.mjs compiles this file in its place): no test hook, so the
 * client always sends to its endpoint's URL, whatever keys `lpg` carries.
 */

/** Always undefined: the published build has no test base URL. @internal */
export function baseUrlOverride(_lpg: object): undefined {
  return undefined;
}
