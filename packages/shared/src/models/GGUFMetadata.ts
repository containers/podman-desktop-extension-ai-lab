/**********************************************************************
 * Copyright (C) 2026 Red Hat, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * SPDX-License-Identifier: Apache-2.0
 ***********************************************************************/

/**
 * Get the maximum context size (in tokens) a model supports, i.e. its training context,
 * from the metadata of its GGUF file (`<architecture>.context_length`).
 * @param metadata the GGUF metadata
 * @returns the maximum context size, or undefined when the metadata does not declare a valid one
 */
export function getGGUFContextLength(metadata: Record<string, unknown> | undefined): number | undefined {
  const architecture = metadata?.['general.architecture'];
  if (typeof architecture !== 'string') return undefined;

  const contextLength = metadata?.[`${architecture}.context_length`];
  // the GGUF parser can return a bigint for 64 bits integers
  const value = typeof contextLength === 'bigint' ? Number(contextLength) : contextLength;
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}
