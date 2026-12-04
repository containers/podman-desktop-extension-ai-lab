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

import { beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { get, type Subscriber } from 'svelte/store';
import type { Conversation } from '@shared/models/IPlaygroundMessage';
import type { ModelInfo } from '@shared/models/IModelInfo';
import { type InferenceServer, InferenceType } from '@shared/models/IInference';
import type { Listener } from '@shared/messages/MessageProxy';
import { conversations } from './conversations';
import { modelsInfo } from '/@/stores/modelsInfo';
import { inferenceServers } from '/@/stores/inferenceServers';
import { rpcBrowser, studioClient } from '/@/utils/client';

vi.mock('/@/utils/client', () => ({
  rpcBrowser: { subscribe: vi.fn() },
  studioClient: { getPlaygroundConversations: vi.fn(), getModelsInfo: vi.fn(), getInferenceServers: vi.fn() },
}));

// the models and the inference servers are cached in their own stores
vi.mock('/@/stores/modelsInfo');
vi.mock('/@/stores/inferenceServers');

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

const server: InferenceServer = {
  container: { containerId: 'container-1', engineId: 'engine-1' },
  models: [model],
  status: 'running',
  type: InferenceType.LLAMA_CPP,
  connection: { port: 8888 },
  labels: {},
};

const unsubscribeMock = vi.fn();
let unsubscribe: (() => void) | undefined;
let onConversationsUpdate: Listener<unknown>;
let updateInferenceServers: Subscriber<InferenceServer[]>;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(studioClient.getPlaygroundConversations).mockResolvedValue([conversation]);
  vi.mocked(rpcBrowser.subscribe).mockImplementation((_channel, listener) => {
    onConversationsUpdate = listener;
    return { unsubscribe: unsubscribeMock };
  });
  vi.mocked(modelsInfo.subscribe).mockImplementation(run => {
    run([model]);
    return (): void => {};
  });
  vi.mocked(inferenceServers.subscribe).mockImplementation(run => {
    updateInferenceServers = run;
    run([]);
    return (): void => {};
  });
  // keep the store started, as the pages do
  unsubscribe = conversations.subscribe(() => {});
  onTestFinished(() => unsubscribe?.());
});

test('backend should be the one of the inference server serving the model', async () => {
  updateInferenceServers([server]);
  await vi.waitFor(() => expect(get(conversations)).toHaveLength(1));

  expect(get(conversations)[0].backend).toBe(InferenceType.LLAMA_CPP);
});

test('backend should default to the first backend of the model without inference server', async () => {
  await vi.waitFor(() => expect(get(conversations)).toHaveLength(1));

  expect(get(conversations)[0].backend).toBe(InferenceType.OPENVINO);
});

test('backend should be none for an unknown model', async () => {
  vi.mocked(studioClient.getPlaygroundConversations).mockResolvedValue([{ ...conversation, modelId: 'unknown' }]);
  unsubscribe?.();
  unsubscribe = conversations.subscribe(() => {});

  await vi.waitFor(() => expect(get(conversations)[0]?.backend).toBe(InferenceType.NONE));
});

test('backend should be refreshed when the inference servers change, without conversation update', async () => {
  // the conversation is created before its inference server
  await vi.waitFor(() => expect(get(conversations)).toHaveLength(1));
  expect(get(conversations)[0].backend).toBe(InferenceType.OPENVINO);

  updateInferenceServers([server]);
  expect(get(conversations)[0].backend).toBe(InferenceType.LLAMA_CPP);

  updateInferenceServers([]);
  expect(get(conversations)[0].backend).toBe(InferenceType.OPENVINO);
});

test('conversation updates should not call the backend RPC methods', async () => {
  await vi.waitFor(() => expect(get(conversations)).toHaveLength(1));
  vi.mocked(studioClient.getPlaygroundConversations).mockClear();

  // a conversation is updated for every token received
  for (let i = 0; i < 20; i++) {
    onConversationsUpdate([{ ...conversation, name: `Playground ${i}` }]);
  }

  expect(get(conversations)[0].name).toBe('Playground 19');
  expect(studioClient.getModelsInfo).not.toHaveBeenCalled();
  expect(studioClient.getInferenceServers).not.toHaveBeenCalled();
  expect(studioClient.getPlaygroundConversations).not.toHaveBeenCalled();
});

test('conversation updates should be reflected immediately', async () => {
  await vi.waitFor(() => expect(get(conversations)).toHaveLength(1));

  onConversationsUpdate([conversation, { ...conversation, id: 'conversation-2', modelId: 'unknown' }]);

  expect(get(conversations).map(c => c.id)).toEqual(['conversation-1', 'conversation-2']);
});

test('the subscription to the conversation updates should be released', () => {
  unsubscribe?.();
  unsubscribe = undefined;

  expect(unsubscribeMock).toHaveBeenCalled();
});
