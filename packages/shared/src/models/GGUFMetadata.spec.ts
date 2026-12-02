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

import { describe, expect, test } from 'vitest';
import { getGGUFContextLength } from './GGUFMetadata';

describe('getGGUFContextLength', () => {
  test('should read the context length of the model architecture', () => {
    expect(
      getGGUFContextLength({
        'general.architecture': 'llama',
        'llama.context_length': 131072,
        'qwen2.context_length': 32768,
      }),
    ).toBe(131072);
  });

  test('should support bigint values', () => {
    expect(getGGUFContextLength({ 'general.architecture': 'qwen3', 'qwen3.context_length': 262144n })).toBe(262144);
  });

  test.each([
    ['undefined metadata', undefined],
    ['empty metadata', {}],
    ['no architecture', { 'llama.context_length': 4096 }],
    ['non string architecture', { 'general.architecture': 1, '1.context_length': 4096 }],
    ['no context length for the architecture', { 'general.architecture': 'llama' }],
    ['context length of another architecture', { 'general.architecture': 'llama', 'qwen2.context_length': 4096 }],
    ['non numeric context length', { 'general.architecture': 'llama', 'llama.context_length': '4096' }],
    ['zero context length', { 'general.architecture': 'llama', 'llama.context_length': 0 }],
    ['negative context length', { 'general.architecture': 'llama', 'llama.context_length': -1 }],
    ['non integer context length', { 'general.architecture': 'llama', 'llama.context_length': 10.5 }],
  ])('should return undefined with %s', (_name, metadata) => {
    expect(getGGUFContextLength(metadata)).toBeUndefined();
  });
});
