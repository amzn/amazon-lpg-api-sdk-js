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
 * Escapes control and line-break characters (C0, DEL, C1, U+2028, U+2029) as `\uXXXX`, so server text (a key ID, an
 * STS message) cannot forge log lines. Backslashes are kept, so a literal `\u000a` reads the same as an escaped
 * newline: the result is for logs, not for parsing. Lower-case hex, as JSON.stringify writes it in the same logs (the
 * SDK's JSON writer for request bodies writes Java's upper-case).
 * @internal
 */
export function printable(text: string): string {
  return text.replace(
    /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}
