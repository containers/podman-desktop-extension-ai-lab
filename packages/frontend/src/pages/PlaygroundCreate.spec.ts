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

import '@testing-library/jest-dom/vitest';
import { render, within } from '@testing-library/svelte';
import { expect, test, vi, beforeEach } from 'vitest';
import { studioClient } from '../utils/client';
import type { ModelInfo } from '@shared/models/IModelInfo';
import { writable } from 'svelte/store';
import userEvent from '@testing-library/user-event';
import * as tasksStore from '/@/stores/tasks';
import * as modelsInfoStore from '/@/stores/modelsInfo';
import * as inferenceServersStore from '/@/stores/inferenceServers';
import type { Task } from '@shared/models/ITask';
import PlaygroundCreate from './PlaygroundCreate.svelte';
import { type InferenceServer, InferenceType } from '@shared/models/IInference';
import * as path from 'node:path';
import * as os from 'node:os';

const dummyLlamaCppModel: ModelInfo = {
  id: 'llama-cpp-model-id',
  name: 'Dummy LlamaCpp model',
  file: {
    file: 'file',
    path: path.resolve(os.tmpdir(), 'path'),
  },
  properties: {},
  description: '',
  backends: [InferenceType.LLAMA_CPP],
};

const dummyWhisperCppModel: ModelInfo = {
  id: 'whisper-cpp-model-id',
  name: 'Dummy Whisper model',
  file: {
    file: 'file',
    path: path.resolve(os.tmpdir(), 'path'),
  },
  properties: {},
  description: '',
  backends: [InferenceType.WHISPER_CPP],
};

const dummyOpenVinoModel: ModelInfo = {
  id: 'openvino-model-id',
  name: 'Dummy Openvino model',
  file: {
    file: 'file',
    path: path.resolve(os.tmpdir(), 'path'),
  },
  properties: {},
  description: '',
  backends: [InferenceType.OPENVINO],
};

vi.mock('../utils/client', async () => {
  return {
    studioClient: {
      requestCreatePlayground: vi.fn(),
      getExtensionConfiguration: vi.fn().mockResolvedValue({}),
      getRegisteredProviders: vi.fn().mockResolvedValue([]),
    },
    rpcBrowser: {
      subscribe: (): unknown => {
        return {
          unsubscribe: (): void => {},
        };
      },
    },
  };
});

vi.mock('/@/stores/tasks', async () => {
  return {
    tasks: vi.fn(),
  };
});

vi.mock('/@/stores/modelsInfo', async () => {
  return {
    modelsInfo: vi.fn(),
  };
});

vi.mock(import('/@/stores/inferenceServers'), async () => {
  return {
    inferenceServers: writable<InferenceServer[]>([]),
  };
});

beforeEach(() => {
  window.HTMLElement.prototype.scrollIntoView = vi.fn();

  const tasksList = writable<Task[]>([]);
  vi.mocked(tasksStore).tasks = tasksList;
  vi.mocked(inferenceServersStore).inferenceServers = writable<InferenceServer[]>([]);
  vi.mocked(studioClient.getRegisteredProviders).mockResolvedValue([
    InferenceType.LLAMA_CPP,
    InferenceType.WHISPER_CPP,
    InferenceType.OPENVINO,
  ]);
});

test('model should be selected by default when runtime is set', async () => {
  const modelsInfoList = writable<ModelInfo[]>([dummyLlamaCppModel]);
  vi.mocked(modelsInfoStore).modelsInfo = modelsInfoList;

  vi.mocked(studioClient.requestCreatePlayground).mockRejectedValue('error creating playground');

  const { container } = render(PlaygroundCreate, { props: { exclude: [InferenceType.NONE] } });

  // Select our runtime
  const dropdown = within(container).getByLabelText('Select Inference Runtime');
  await userEvent.click(dropdown);

  const llamacppOption = within(container).getByText(InferenceType.LLAMA_CPP);
  await userEvent.click(llamacppOption);

  const model = within(container).getByText(dummyLlamaCppModel.name);
  expect(model).toBeInTheDocument();
});

test('selecting a runtime filters the displayed models', async () => {
  const modelsInfoList = writable<ModelInfo[]>([dummyLlamaCppModel, dummyWhisperCppModel, dummyOpenVinoModel]);
  vi.mocked(modelsInfoStore).modelsInfo = modelsInfoList;

  const { container } = render(PlaygroundCreate, { props: { exclude: [InferenceType.NONE] } });

  // Select our runtime
  const dropdown = within(container).getByLabelText('Select Inference Runtime');
  await userEvent.click(dropdown);

  const openvinoOption = within(container).getByText(InferenceType.OPENVINO);
  await userEvent.click(openvinoOption);

  expect(within(container).queryByText(dummyOpenVinoModel.name)).toBeInTheDocument();
  expect(within(container).queryByText(dummyLlamaCppModel.name)).toBeNull();
  expect(within(container).queryByText(dummyWhisperCppModel.name)).toBeNull();
});

test('should show warning when no local models are available', () => {
  const modelsInfoList = writable<ModelInfo[]>([]);
  vi.mocked(modelsInfoStore).modelsInfo = modelsInfoList;

  const { container } = render(PlaygroundCreate);

  const warning = within(container).getByText(/You don't have any models downloaded/);
  expect(warning).toBeInTheDocument();
});

test('should display error message if createPlayground fails', async () => {
  const modelsInfoList = writable<ModelInfo[]>([dummyLlamaCppModel]);
  vi.mocked(modelsInfoStore).modelsInfo = modelsInfoList;

  vi.mocked(studioClient.requestCreatePlayground).mockRejectedValue('error creating playground');

  const { container } = render(PlaygroundCreate);

  const errorMessage = within(container).queryByLabelText('Error Message Content');
  expect(errorMessage).not.toBeInTheDocument();

  // Select the runtime first
  const runtimeDropdown = within(container).getByLabelText('Select Inference Runtime');
  await userEvent.click(runtimeDropdown);

  const runtimeOption = within(container).getByText(InferenceType.LLAMA_CPP);
  await userEvent.click(runtimeOption);

  const createButton = within(container).getByTitle('Create playground');
  await userEvent.click(createButton);

  const errorMessageAfterSubmit = within(container).queryByLabelText('Error Message Content');
  expect(errorMessageAfterSubmit).toBeInTheDocument();
  expect(errorMessageAfterSubmit?.textContent).equal('error creating playground');
});

test('model supporting several backends should be displayed for each of its runtimes', async () => {
  const multiBackendModel = {
    ...dummyLlamaCppModel,
    id: 'multi-backend-model',
    name: 'Multi Backend Model',
    backends: [InferenceType.LLAMA_CPP, InferenceType.OPENVINO],
  };
  vi.mocked(modelsInfoStore).modelsInfo = writable<ModelInfo[]>([multiBackendModel]);
  vi.mocked(studioClient.requestCreatePlayground).mockResolvedValue('tracking-id');

  const { container } = render(PlaygroundCreate, { props: { exclude: [InferenceType.NONE] } });

  const dropdown = within(container).getByLabelText('Select Inference Runtime');
  await userEvent.click(dropdown);
  await userEvent.click(within(container).getByText(InferenceType.OPENVINO));

  within(container).getByText(multiBackendModel.name);

  await userEvent.click(within(container).getByTitle('Create playground'));
  expect(studioClient.requestCreatePlayground).toHaveBeenCalledWith(
    undefined,
    expect.objectContaining({ id: multiBackendModel.id }),
    InferenceType.OPENVINO,
  );
});

test('should show a note when the model is already served using another runtime', async () => {
  const multiBackendModel = {
    ...dummyLlamaCppModel,
    backends: [InferenceType.LLAMA_CPP, InferenceType.OPENVINO],
  };
  vi.mocked(modelsInfoStore).modelsInfo = writable<ModelInfo[]>([multiBackendModel]);
  vi.mocked(inferenceServersStore).inferenceServers = writable<InferenceServer[]>([
    { models: [multiBackendModel], type: InferenceType.LLAMA_CPP } as unknown as InferenceServer,
  ]);

  const { container } = render(PlaygroundCreate, { props: { exclude: [InferenceType.NONE] } });

  const dropdown = within(container).getByLabelText('Select Inference Runtime');
  await userEvent.click(dropdown);
  await userEvent.click(within(container).getByText(InferenceType.OPENVINO));

  expect(within(container).getByRole('note')).toHaveTextContent(
    'The model is already served by an inference server using llama-cpp, which will be reused.',
  );
});

test('model runtime should be selectable among the runtimes supported by the model', async () => {
  const multiBackendModel = {
    ...dummyLlamaCppModel,
    backends: [InferenceType.LLAMA_CPP, InferenceType.OPENVINO],
  };
  vi.mocked(modelsInfoStore).modelsInfo = writable<ModelInfo[]>([multiBackendModel, dummyWhisperCppModel]);
  vi.mocked(studioClient.requestCreatePlayground).mockResolvedValue('tracking-id');

  const { container } = render(PlaygroundCreate);

  const modelRuntime = await vi.waitFor(() => within(container).getByLabelText('Select Model Runtime'));
  await userEvent.click(modelRuntime);
  // only the runtimes supported by the model are listed
  expect(within(container).queryByText(InferenceType.WHISPER_CPP)).not.toBeInTheDocument();
  await userEvent.click(within(container).getByText(InferenceType.OPENVINO));

  await userEvent.click(within(container).getByTitle('Create playground'));
  expect(studioClient.requestCreatePlayground).toHaveBeenCalledWith(
    undefined,
    expect.objectContaining({ id: multiBackendModel.id }),
    InferenceType.OPENVINO,
  );
});

test('model runtime should not be displayed for a model supporting a single runtime', async () => {
  vi.mocked(modelsInfoStore).modelsInfo = writable<ModelInfo[]>([dummyLlamaCppModel]);
  vi.mocked(studioClient.requestCreatePlayground).mockResolvedValue('tracking-id');

  const { container } = render(PlaygroundCreate);

  await vi.waitFor(() => expect(studioClient.getRegisteredProviders).toHaveBeenCalled());
  expect(within(container).queryByLabelText('Select Model Runtime')).not.toBeInTheDocument();

  await userEvent.click(within(container).getByTitle('Create playground'));
  await vi.waitFor(() =>
    expect(studioClient.requestCreatePlayground).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ id: dummyLlamaCppModel.id }),
      InferenceType.LLAMA_CPP,
    ),
  );
});
