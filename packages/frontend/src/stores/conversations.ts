/**********************************************************************
 * Copyright (C) 2024 Red Hat, Inc.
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

import type { Readable } from 'svelte/store';
import { derived, readable } from 'svelte/store';
import { MSG_CONVERSATIONS_UPDATE } from '@shared/Messages';
import { rpcBrowser, studioClient } from '/@/utils/client';
import type { Conversation } from '@shared/models/IPlaygroundMessage';
import type { ModelInfo } from '@shared/models/IModelInfo';
import type { InferenceServer, InferenceType } from '@shared/models/IInference';
import { toInferenceType } from '@shared/models/IInference';
import { modelsInfo } from '/@/stores/modelsInfo';
import { inferenceServers } from '/@/stores/inferenceServers';

export interface ConversationWithBackend extends Conversation {
  backend: InferenceType;
}

// RPCReadable cannot be used here, as it is doing some debouncing, and we want
// to get the conversation as soon as the tokens arrive here, instead getting them by packets
const rawConversations: Readable<Conversation[]> = readable<Conversation[]>([], set => {
  const sub = rpcBrowser.subscribe(MSG_CONVERSATIONS_UPDATE, conversations => {
    set(conversations);
  });
  // Initialize the store manually
  studioClient
    .getPlaygroundConversations()
    .then(state => {
      set(state);
    })
    .catch((err: unknown) => console.error(`Error getting playground conversations:`, err));
  return () => {
    sub.unsubscribe();
  };
});

// The backend is derived from the models and the inference servers stores (which are cached), instead of
// being fetched on each conversation update: a conversation is updated for every token received, and
// the backend must be refreshed when the inference servers change.
export const conversations: Readable<ConversationWithBackend[]> = derived(
  [rawConversations, modelsInfo, inferenceServers],
  ([$conversations, $modelsInfo, $inferenceServers]) =>
    $conversations.map(conversation => ({
      ...conversation,
      backend: getModelBackend($modelsInfo, $inferenceServers, conversation.modelId),
    })),
);

// a model may support several backends: use the one of the inference server serving the model,
// or the preferred backend of the model
function getModelBackend(modelsInfo: ModelInfo[], servers: InferenceServer[], modelId: string): InferenceType {
  const server = servers.find(server => server.models.some(model => model.id === modelId));
  if (server) return server.type;
  const backend = modelsInfo.find(modelInfo => modelInfo.id === modelId)?.backends?.[0];
  return toInferenceType(backend);
}
