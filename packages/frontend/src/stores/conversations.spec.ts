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

import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { get, type Writable } from 'svelte/store';
import type { Conversation } from '@shared/models/IPlaygroundMessage';
import type { ModelInfo } from '@shared/models/IModelInfo';
import { type InferenceServer, InferenceType } from '@shared/models/IInference';
import { conversations } from './conversations';
import { modelsInfo } from '/@/stores/modelsInfo';
import { inferenceServers } from '/@/stores/inferenceServers';

const mocks = vi.hoisted(() => ({
  getPlaygroundConversations: vi.fn(),
  getModelsInfo: vi.fn(),
  getInferenceServers: vi.fn(),
  subscribe: vi.fn(),
  unsubscribe: vi.fn(),
}));

vi.mock('/@/utils/client', () => ({
  rpcBrowser: { subscribe: mocks.subscribe },
  studioClient: {
    getPlaygroundConversations: mocks.getPlaygroundConversations,
    getModelsInfo: mocks.getModelsInfo,
    getInferenceServers: mocks.getInferenceServers,
  },
}));

// the models and the inference servers are cached in their own stores
vi.mock('/@/stores/modelsInfo', async () => {
  const { writable } = await import('svelte/store');
  return { modelsInfo: writable([]) };
});
vi.mock('/@/stores/inferenceServers', async () => {
  const { writable } = await import('svelte/store');
  return { inferenceServers: writable([]) };
});

const model: ModelInfo = {
  id: 'model-1',
  name: 'Model 1',
  description: '',
  backends: [InferenceType.OPENVINO, InferenceType.LLAMA_CPP],
};

const conversation: Conversation = {
  id: 'conversation-1',
  name: 'Playground 1',
  modelId: model.id,
  messages: [],
  usage: { completion_tokens: 0, prompt_tokens: 0 },
};

const server = {
  container: { containerId: 'container-1', engineId: 'engine-1' },
  models: [model],
  status: 'running',
  type: InferenceType.LLAMA_CPP,
  connection: { port: 8888 },
  labels: {},
} as unknown as InferenceServer;

let unsubscribe: (() => void) | undefined;
let modelsInfoStore: Writable<ModelInfo[]>;
let inferenceServersStore: Writable<InferenceServer[]>;
let onConversationsUpdate: (conversations: Conversation[]) => void;

beforeEach(() => {
  vi.clearAllMocks();
  modelsInfoStore = modelsInfo as Writable<ModelInfo[]>;
  inferenceServersStore = inferenceServers as Writable<InferenceServer[]>;
  modelsInfoStore.set([model]);
  inferenceServersStore.set([]);
  mocks.getPlaygroundConversations.mockResolvedValue([conversation]);
  mocks.getModelsInfo.mockResolvedValue([model]);
  mocks.getInferenceServers.mockResolvedValue([]);
  mocks.subscribe.mockImplementation((_channel, listener) => {
    onConversationsUpdate = listener;
    return { unsubscribe: mocks.unsubscribe };
  });
  // keep the store started, as the pages do
  unsubscribe = conversations.subscribe(() => {});
});

afterEach(() => {
  unsubscribe?.();
});

test('backend should be the one of the inference server serving the model', async () => {
  inferenceServersStore.set([server]);
  await vi.waitFor(() => expect(get(conversations)).toHaveLength(1));

  expect(get(conversations)[0].backend).toBe(InferenceType.LLAMA_CPP);
});

test('backend should default to the first backend of the model without inference server', async () => {
  await vi.waitFor(() => expect(get(conversations)).toHaveLength(1));

  expect(get(conversations)[0].backend).toBe(InferenceType.OPENVINO);
});

test('backend should be none for an unknown model', async () => {
  mocks.getPlaygroundConversations.mockResolvedValue([{ ...conversation, modelId: 'unknown' }]);
  unsubscribe?.();
  unsubscribe = conversations.subscribe(() => {});

  await vi.waitFor(() => expect(get(conversations)[0]?.backend).toBe(InferenceType.NONE));
});

test('backend should be refreshed when the inference servers change, without conversation update', async () => {
  // the conversation is created before its inference server
  await vi.waitFor(() => expect(get(conversations)).toHaveLength(1));
  expect(get(conversations)[0].backend).toBe(InferenceType.OPENVINO);

  inferenceServersStore.set([server]);
  expect(get(conversations)[0].backend).toBe(InferenceType.LLAMA_CPP);

  inferenceServersStore.set([]);
  expect(get(conversations)[0].backend).toBe(InferenceType.OPENVINO);
});

test('conversation updates should not call the backend RPC methods', async () => {
  await vi.waitFor(() => expect(get(conversations)).toHaveLength(1));
  vi.clearAllMocks();

  // a conversation is updated for every token received
  for (let i = 0; i < 20; i++) {
    onConversationsUpdate([{ ...conversation, name: `Playground ${i}` }]);
  }

  expect(get(conversations)[0].name).toBe('Playground 19');
  expect(mocks.getModelsInfo).not.toHaveBeenCalled();
  expect(mocks.getInferenceServers).not.toHaveBeenCalled();
  expect(mocks.getPlaygroundConversations).not.toHaveBeenCalled();
});

test('conversation updates should be reflected immediately', async () => {
  await vi.waitFor(() => expect(get(conversations)).toHaveLength(1));

  onConversationsUpdate([conversation, { ...conversation, id: 'conversation-2', modelId: 'unknown' }]);

  expect(get(conversations).map(c => c.id)).toEqual(['conversation-1', 'conversation-2']);
});

test('the subscription to the conversation updates should be released', () => {
  unsubscribe?.();
  unsubscribe = undefined;

  expect(mocks.unsubscribe).toHaveBeenCalled();
});
