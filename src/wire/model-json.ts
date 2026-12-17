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
 * The model <-> wire JSON codec the client uses (Java's DTO mappers plus google-http-client's JSON), for partners
 * who send or read Lending Partner Gateway (LPG) JSON themselves. `toWireJson` gives exactly the JSON text the SDK
 * signs (Java's bytes: sorted keys, nulls omitted, primitives sent, `BigDecimal.toString()` decimals, RFC 3339 UTC
 * dates with milliseconds; plus the unmodelled members a decoded model carries); `fromWireJson` reads as the client
 * reads a response. A decoded model keeps the JSON members the SDK does not model (see `unknownFields`; numbers in
 * them are `JsonNumber` values), and a spread copy (`{ ...model }`) does not carry them.
 */
import { decode, encode, shown } from "./codec.js";
import { parseJson, stringifyJson } from "./json.js";
import { schemaNameList, type SchemaName } from "./schema.js";

/**
 * A model (or wire DTO) type name the codec knows: `"Application"`, `"Loan"`, `"VerificationKeyDto"`, ... (checked at
 * run time: an unknown name is a TypeError).
 */
export type ModelName = string;

/**
 * The {@link SchemaName} of a model name, or a TypeError naming the unknown name (escaped and shortened). The request
 * pipeline checks its names here too.
 * @internal
 */
export function toSchemaName(modelName: string): SchemaName {
  if (!(schemaNameList as readonly string[]).includes(modelName)) {
    throw new TypeError(`Unknown model type: ${shown(String(modelName))}`);
  }
  return modelName as SchemaName;
}

/**
 * The JSON text the SDK sends for `model` as a `modelName` (Java SDK 1.0.0: <Model>MapperImpl.clientToNetwork in
 * http/model/mapper/impl/, then LPGHttpContent.writeTo). Members the model type requires are not checked here, as
 * Java's request handler does not check them.
 * @throws TypeError for a null model, an unknown name, or a member the SDK refuses to send (wrong type, an enum value
 * it does not know, a date outside the years 0001-9999), also in a model {@link fromWireJson} returned.
 */
export function toWireJson(model: object, modelName: ModelName): string {
  if (model === null || model === undefined) throw new TypeError("model is marked non-null but is null");
  return stringifyJson(encode(model, toSchemaName(modelName)));
}

/**
 * A model read from JSON text as the client reads a response (Java SDK 1.0.0: LPGRequestHandler's JSON parser, then
 * <Model>MapperImpl.networkToClient); `null` is an empty model.
 * @returns the model, typed `unknown`: check or cast it to the model type `modelName` names before use (a `...Dto`
 * name is a plain object). A JSON `null` array element is an `undefined` element of the result, which the element
 * type does not show; writing that list back is a TypeError.
 * @throws TypeError for a non-string or an unknown name; SyntaxError for text that is not JSON;
 * LPGInvalidResponseError for JSON that is not an object or `null`, or a member of the wrong JSON type, as the client
 * reports it in a response: the message reads "Invalid response: unexpected value for <path>" also for JSON the caller
 * passed.
 */
export function fromWireJson(json: string, modelName: ModelName): unknown {
  if (typeof json !== "string") throw new TypeError("json must be a string");
  const name = toSchemaName(modelName);
  return decode(parseJson(json), name);
}
