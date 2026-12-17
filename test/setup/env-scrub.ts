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
 * The machine-independent test environment the vitest config sets up: no AWS_* (other than the two below), proxy or
 * Node TLS trust variables, and AWS_CONFIG_FILE / AWS_SHARED_CREDENTIALS_FILE pointing at a path that does not exist.
 */

/** Names of the variables that would make the verdict depend on the machine. */
const MACHINE_ENV = /^AWS_|^(all|https?|no)_proxy$|^NODE_TLS_REJECT_UNAUTHORIZED$|^NODE_EXTRA_CA_CERTS$/i;

/** A copy of `env` without those variables, with both AWS file variables set to `noAwsConfig`. */
export function scrubbedEnv(
  env: Record<string, string | undefined>,
  noAwsConfig: string,
): Record<string, string | undefined> {
  const out = Object.fromEntries(Object.entries(env).filter(([k]) => !MACHINE_ENV.test(k)));
  return { ...out, AWS_CONFIG_FILE: noAwsConfig, AWS_SHARED_CREDENTIALS_FILE: noAwsConfig };
}
