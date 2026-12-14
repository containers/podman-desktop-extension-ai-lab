/**********************************************************************
 * Copyright (C) 2024-2025 Red Hat, Inc.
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
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { studioClient } from '/@/utils/client';
import { fireEvent, render, screen } from '@testing-library/svelte';
import CreateService from '/@/pages/CreateService.svelte';
import type { Task } from '@shared/models/ITask';
import userEvent from '@testing-library/user-event';
import { type InferenceServer, InferenceType } from '@shared/models/IInference';

import type { ModelInfo } from '@shared/models/IModelInfo';
import { readable, writable } from 'svelte/store';
import { router } from 'tinro';
import type { ContainerConnectionInfo, ContainerProviderConnectionInfo } from '@shared/models/IContainerConnectionInfo';
import * as path from 'node:path';
import * as os from 'node:os';
import { VMType } from '@shared/models/IPodman';
// stores
import * as ConnectionStore from '/@/stores/containerProviderConnections';
import * as InferenceStore from '/@/stores/inferenceServers';
import * as ModelsInfoStore from '/@/stores/modelsInfo';
import * as TaskStore from '/@/stores/tasks';

vi.mock('/@/stores/containerProviderConnections');
vi.mock('/@/stores/inferenceServers');
vi.mock('/@/stores/modelsInfo');
vi.mock('/@/stores/tasks');
vi.mock('/@/stores/extensionConfiguration');
vi.mock('../utils/client', () => ({
  studioClient: {
    requestCreateInferenceServer: vi.fn(),
    getHostFreePort: vi.fn(),
    getModelMetadata: vi.fn(),
    checkContainerConnectionStatusAndResources: vi.fn(),
    getExtensionConfiguration: vi.fn(),
    getRegisteredProviders: vi.fn(),
  },
  rpcBrowser: {
    subscribe: (): unknown => {
      return {
        unsubscribe: (): void => {},
      };
    },
  },
}));

const DUMMY_DOWNLOADED_MODEL: ModelInfo = {
  id: 'dummy-model-id',
  file: {
    file: 'fake-file',
    path: 'fake-path',
  },
  name: 'dummy-name',
  description: 'fake description',
  properties: {},
  memory: 10,
};

const noMachineConnectionInfo: ContainerConnectionInfo = {
  status: 'no-machine',
  canRedirect: true,
};

const runningMachineConnectionInfo: ContainerConnectionInfo = {
  name: 'Podman machine',
  status: 'running',
  canRedirect: true,
};

const lowResourceMachineConnectionInfo: ContainerConnectionInfo = {
  name: 'Podman Machine',
  canEdit: true,
  canRedirect: true,
  cpus: 12,
  cpusExpected: 10,
  memoryExpected: 10,
  memoryIdle: 5,
  status: 'low-resources',
};

const containerProviderConnection: ContainerProviderConnectionInfo = {
  name: 'Dummy connainter connection provider',
  status: 'started',
  type: 'podman',
  vmType: VMType.QEMU,
  providerId: 'podman',
};

beforeEach(() => {
  vi.resetAllMocks();

  vi.mocked(InferenceStore).inferenceServers = readable([
    { container: { containerId: 'dummyContainerId' } } as InferenceServer,
  ]);
  vi.mocked(ModelsInfoStore).modelsInfo = readable([DUMMY_DOWNLOADED_MODEL]);
  vi.mocked(TaskStore).tasks = readable([]);
  vi.mocked(ConnectionStore).containerProviderConnections = readable([containerProviderConnection]);

  vi.mocked(studioClient.checkContainerConnectionStatusAndResources).mockResolvedValue(runningMachineConnectionInfo);
  vi.mocked(studioClient.requestCreateInferenceServer).mockResolvedValue('dummyTrackingId');
  vi.mocked(studioClient.getHostFreePort).mockResolvedValue(8888);
  vi.mocked(studioClient.getModelMetadata).mockResolvedValue({});
  vi.mocked(studioClient.getRegisteredProviders).mockResolvedValue([
    InferenceType.LLAMA_CPP,
    InferenceType.WHISPER_CPP,
    InferenceType.OPENVINO,
  ]);
  vi.mocked(studioClient.getExtensionConfiguration).mockResolvedValue({
    experimentalGPU: false,
    apiPort: 0,
    inferenceRuntime: 'llama-cpp',
    modelsPath: '',
    modelUploadDisabled: false,
    showGPUPromotion: false,
    appearance: 'dark',
  });

  window.HTMLElement.prototype.scrollIntoView = vi.fn();
});

test('create button should be disabled when no model id provided', async () => {
  vi.mocked(ModelsInfoStore).modelsInfo = readable([]);
  render(CreateService);

  await vi.waitFor(() => {
    const createBtn = screen.getByTitle('Create service');
    expect(createBtn).toBeDefined();
    expect(createBtn.attributes.getNamedItem('disabled')).toBeTruthy();
  });
});

test('expect error message to be displayed when no model locally', async () => {
  // mock an empty store to simulate no models
  vi.mocked(ModelsInfoStore).modelsInfo = readable([]);
  render(CreateService);

  await vi.waitFor(() => {
    const alert = screen.getByRole('alert');
    expect(alert).toBeDefined();
  });
});

test('expect error message to be hidden when models locally', () => {
  render(CreateService);

  const alert = screen.queryByRole('alert');
  expect(alert).toBeNull();
});

test('button click should call createInferenceServer', async () => {
  render(CreateService);

  let createBtn: HTMLElement | undefined = undefined;
  await vi.waitFor(() => {
    createBtn = screen.getByTitle('Create service');
    expect(createBtn).toBeDefined();
    expect(createBtn).toBeEnabled();
  });

  if (createBtn === undefined) throw new Error('createBtn undefined');

  await fireEvent.click(createBtn);
  expect(vi.mocked(studioClient.requestCreateInferenceServer)).toHaveBeenCalledWith({
    modelsInfo: [DUMMY_DOWNLOADED_MODEL],
    port: 8888,
    connection: containerProviderConnection,
  });
});

test('no containerProviderConnections should have no running container error', async () => {
  // mock an empty store
  vi.mocked(ConnectionStore).containerProviderConnections = readable([]);

  const { getByTitle, getByRole } = render(CreateService);

  const createBtn: HTMLElement = await vi.waitFor(() => {
    const element = getByTitle('Create service');
    expect(element).toBeDefined();
    return element;
  });
  expect(createBtn).toBeDisabled();

  const alert = getByRole('alert');
  expect(alert).toHaveTextContent('No running container engine found');
});

test('no container error should disappear if one get available', async () => {
  // mock an empty store
  const store = writable<ContainerProviderConnectionInfo[]>([]);
  vi.mocked(ConnectionStore).containerProviderConnections = store;

  const { getByRole, queryByRole } = render(CreateService);

  // First we should have the error
  await vi.waitFor(() => {
    const alert = getByRole('alert');
    expect(alert).toHaveTextContent('No running container engine found');
  });

  // let's fill the store
  store.set([containerProviderConnection]);

  // wait for error to be removed
  await vi.waitFor(() => {
    const alert = queryByRole('alert');
    expect(alert).toBeNull();
  });
});

test('tasks progress should not be visible by default', async () => {
  render(CreateService);

  const status = screen.queryByRole('status');
  expect(status).toBeNull();
});

test('tasks should be displayed after requestCreateInferenceServer', async () => {
  const store = writable<Task[]>([]);
  vi.mocked(TaskStore).tasks = store;

  render(CreateService, {
    trackingId: 'dummyTrackingId',
  });

  const createBtn: HTMLElement = await vi.waitFor(() => {
    const element = screen.getByTitle('Create service');
    expect(element).toBeDefined();
    return element;
  });

  await fireEvent.click(createBtn);

  await vi.waitFor(() => {
    expect(studioClient.requestCreateInferenceServer).toHaveBeenCalled();
  });

  store.set([
    {
      id: 'dummyTaskId',
      labels: {
        trackingId: 'dummyTrackingId',
      },
      name: 'Dummy Task name',
      state: 'loading',
    },
  ]);

  await vi.waitFor(() => {
    const status = screen.getByRole('status');
    expect(status).toBeDefined();
  });
});

test('port input should update on user input', async () => {
  render(CreateService);

  const portInput: HTMLInputElement = screen.getByRole('textbox', { name: 'Port input' });
  expect(portInput).toBeDefined();

  await fireEvent.input(portInput, '8888');

  await vi.waitFor(() => {
    expect(portInput.value).toBe('8888');
  });
});

test('form should be disabled when loading', async () => {
  const store = writable<Task[]>([]);
  vi.mocked(TaskStore).tasks = store;

  render(CreateService, {
    trackingId: 'dummyTrackingId',
  });

  const createBtn: HTMLElement = await vi.waitFor(() => {
    const element = screen.getByTitle('Create service');
    expect(element).toBeDefined();
    return element;
  });

  await fireEvent.click(createBtn);

  await vi.waitFor(() => {
    expect(studioClient.requestCreateInferenceServer).toHaveBeenCalled();
  });

  store.set([
    {
      id: 'dummyTaskId',
      labels: {
        trackingId: 'dummyTrackingId',
      },
      name: 'Dummy Task name',
      state: 'loading',
    },
  ]);

  await vi.waitFor(() => {
    const input = screen.getByRole('textbox', { name: 'Port input' });
    expect(input).toBeDisabled();
  });
});

test('should display error message if createService fails', async () => {
  vi.mocked(studioClient.requestCreateInferenceServer).mockRejectedValue('error creating service');
  render(CreateService);

  const createBtn: HTMLElement = await vi.waitFor(() => {
    const element = screen.getByTitle('Create service');
    expect(element).toBeDefined();
    return element;
  });

  const errorMessage = screen.queryByLabelText('Error Message Content');
  expect(errorMessage).not.toBeInTheDocument();

  await userEvent.click(createBtn);

  const errorMessageAfterSubmit = screen.getByLabelText('Error Message Content');
  expect(errorMessageAfterSubmit).toBeInTheDocument();
  expect(errorMessageAfterSubmit?.textContent).equal('error creating service');
});

test('should display connectionInfo message if there is no running connection', async () => {
  vi.mocked(studioClient.checkContainerConnectionStatusAndResources).mockResolvedValue(noMachineConnectionInfo);
  render(CreateService);

  await vi.waitFor(() => {
    const banner = screen.getByLabelText('Container connection info banner');
    expect(banner).toBeInTheDocument();
  });
});

test('should display connectionInfo message if there is a podman connection with low resources', async () => {
  vi.mocked(studioClient.checkContainerConnectionStatusAndResources).mockResolvedValue(
    lowResourceMachineConnectionInfo,
  );
  const modelsInfoList = writable<ModelInfo[]>([
    {
      id: 'id',
      file: {
        file: 'file',
        path: path.resolve(os.tmpdir(), 'path'),
      },
      memory: 10,
    } as unknown as ModelInfo,
  ]);
  vi.mocked(ModelsInfoStore).modelsInfo = modelsInfoList;
  render(CreateService);

  await vi.waitFor(() => {
    const banner = screen.getByLabelText('Container connection info banner');
    expect(banner).toBeInTheDocument();
  });
});

test('there should be NO banner if there is a running podman connection having enough resources', async () => {
  const modelsInfoList = writable<ModelInfo[]>([
    {
      id: 'id',
      file: {
        file: 'file',
        path: path.resolve(os.tmpdir(), 'path'),
      },
      memory: 10,
    } as unknown as ModelInfo,
  ]);
  vi.mocked(ModelsInfoStore).modelsInfo = modelsInfoList;
  render(CreateService);

  await vi.waitFor(() => {
    const banner = screen.queryByLabelText('Container connection info banner');
    expect(banner).not.toBeInTheDocument();
  });
});

test('model-id query should be used to select default model', async () => {
  const modelsInfoList = writable<ModelInfo[]>([
    {
      id: 'model-id-1',
      file: {
        file: 'file',
        path: '/path',
      },
    } as unknown as ModelInfo,
    {
      id: 'model-id-2',
      file: {
        file: 'file',
        path: '/path',
      },
    } as unknown as ModelInfo,
  ]);
  vi.mocked(ModelsInfoStore).modelsInfo = modelsInfoList;
  router.location.query.set('model-id', 'model-id-2');

  render(CreateService);
  const createBtn = screen.getByTitle('Create service');

  await vi.waitFor(() => {
    expect(createBtn).toBeEnabled();
  });

  await fireEvent.click(createBtn);

  await vi.waitFor(() => {
    expect(studioClient.requestCreateInferenceServer).toHaveBeenCalledWith({
      modelsInfo: [expect.objectContaining({ id: 'model-id-2' })],
      port: 8888,
      connection: containerProviderConnection,
    });
  });
});

test('models with backend "none" should be filtered out', async () => {
  const modelsInfoList = writable<ModelInfo[]>([
    {
      id: 'model-valid',
      name: 'Valid Model',
      description: 'A model with a valid backend',
      backends: ['llama-cpp'],
      file: {
        file: 'file',
        path: '/valid-path',
      },
    } as unknown as ModelInfo,
    {
      id: 'model-none',
      name: 'None Backend Model',
      description: 'A model with backend none',
      backends: ['none'],
      file: {
        file: 'file',
        path: '/none-path',
      },
    } as unknown as ModelInfo,
  ]);

  vi.mocked(ModelsInfoStore).modelsInfo = modelsInfoList;
  router.location.query.set('model-id', 'model-valid');

  render(CreateService);
  expect(screen.queryByText('None Backend Model')).toBeNull();
  const createBtn = screen.getByTitle('Create service');

  await vi.waitFor(() => {
    expect(createBtn).toBeEnabled();
  });

  await fireEvent.click(createBtn);

  expect(vi.mocked(studioClient.requestCreateInferenceServer)).toHaveBeenCalledWith(
    expect.objectContaining({
      modelsInfo: [expect.objectContaining({ id: 'model-valid' })],
    }),
  );
});

describe('context size', () => {
  const DUMMY_LLAMA_MODEL: ModelInfo = {
    ...DUMMY_DOWNLOADED_MODEL,
    id: 'dummy-llama-id',
    name: 'dummy-llama-name',
  };

  const metadataWithContext = (contextLength: number): Record<string, unknown> => ({
    'general.architecture': 'llama',
    'llama.context_length': contextLength,
  });

  beforeEach(() => {
    vi.mocked(ModelsInfoStore).modelsInfo = readable([DUMMY_LLAMA_MODEL]);
    vi.mocked(studioClient.getModelMetadata).mockResolvedValue(metadataWithContext(131072));
  });

  test('context size input should be hidden when the model does not declare a context length', async () => {
    vi.mocked(studioClient.getModelMetadata).mockResolvedValue({ 'general.architecture': 'whisper' });

    render(CreateService);

    await vi.waitFor(() => {
      expect(screen.getByTitle('Create service')).toBeEnabled();
    });
    await vi.waitFor(() => expect(studioClient.getModelMetadata).toHaveBeenCalledWith('dummy-llama-id'));
    expect(screen.queryByLabelText('Context size input')).toBeNull();
  });

  test('context size input should be hidden when the model metadata cannot be read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(studioClient.getModelMetadata).mockRejectedValue(new Error('not a gguf'));

    render(CreateService);

    await vi.waitFor(() => expect(studioClient.getModelMetadata).toHaveBeenCalledWith('dummy-llama-id'));
    await vi.waitFor(() => {
      expect(screen.getByTitle('Create service')).toBeEnabled();
    });
    expect(screen.queryByLabelText('Context size input')).toBeNull();
  });

  test('context size should not be sent when the model does not declare a context length', async () => {
    vi.mocked(studioClient.getModelMetadata).mockResolvedValue({});

    render(CreateService);

    const createBtn = screen.getByTitle('Create service');
    await vi.waitFor(() => expect(createBtn).toBeEnabled());
    await fireEvent.click(createBtn);

    expect(studioClient.requestCreateInferenceServer).toHaveBeenCalledWith(
      expect.objectContaining({ ctxSize: undefined }),
    );
  });

  test('context size input should be visible with the default value', async () => {
    render(CreateService);

    const input = await vi.waitFor(() => screen.getByLabelText('Context size input'));
    expect(input).toHaveValue('4096');
  });

  test('the model maximum should be shown next to the label', async () => {
    render(CreateService);

    await vi.waitFor(() => screen.getByLabelText('Context size input'));
    expect(screen.getByText('Context size (tokens) - Max 131072')).toBeInTheDocument();
  });

  test('the default context size should not exceed the model maximum', async () => {
    vi.mocked(studioClient.getModelMetadata).mockResolvedValue(metadataWithContext(2048));

    render(CreateService);

    const input = await vi.waitFor(() => screen.getByLabelText('Context size input'));
    expect(input).toHaveValue('2048');
  });

  test('default context size should be sent when creating a service', async () => {
    render(CreateService);

    await vi.waitFor(() => screen.getByLabelText('Context size input'));
    const createBtn = screen.getByTitle('Create service');
    await vi.waitFor(() => expect(createBtn).toBeEnabled());
    await fireEvent.click(createBtn);

    expect(studioClient.requestCreateInferenceServer).toHaveBeenCalledWith({
      modelsInfo: [DUMMY_LLAMA_MODEL],
      port: 8888,
      connection: containerProviderConnection,
      ctxSize: 4096,
    });
  });

  test('context size set by the user should be sent when creating a service', async () => {
    render(CreateService);

    const input = await vi.waitFor(() => screen.getByLabelText('Context size input'));
    await userEvent.clear(input);
    await userEvent.type(input, '32768');

    const createBtn = screen.getByTitle('Create service');
    await vi.waitFor(() => expect(createBtn).toBeEnabled());
    await fireEvent.click(createBtn);

    expect(studioClient.requestCreateInferenceServer).toHaveBeenCalledWith(expect.objectContaining({ ctxSize: 32768 }));
  });

  test('create button should be disabled when the context size exceeds the model maximum', async () => {
    vi.mocked(studioClient.getModelMetadata).mockResolvedValue(metadataWithContext(32768));

    render(CreateService);

    const input = await vi.waitFor(() => screen.getByLabelText('Context size input'));
    await userEvent.clear(input);
    await userEvent.type(input, '32769');

    await vi.waitFor(() => {
      expect(screen.getByTitle('Create service')).toBeDisabled();
    });
  });

  test('a context size above 131072 should be accepted when the model supports it', async () => {
    vi.mocked(studioClient.getModelMetadata).mockResolvedValue(metadataWithContext(262144));

    render(CreateService);

    const input = await vi.waitFor(() => screen.getByLabelText('Context size input'));
    await userEvent.clear(input);
    await userEvent.type(input, '200000');

    const createBtn = screen.getByTitle('Create service');
    await vi.waitFor(() => expect(createBtn).toBeEnabled());
    await fireEvent.click(createBtn);

    expect(studioClient.requestCreateInferenceServer).toHaveBeenCalledWith(
      expect.objectContaining({ ctxSize: 200000 }),
    );
  });

  test('the help text should explain the context size', async () => {
    render(CreateService);

    await vi.waitFor(() => screen.getByLabelText('Context size input'));
    expect(screen.getByText(/How much text the model can handle at once/)).toBeInTheDocument();
    expect(screen.getByText(/delete and recreate the service/)).toBeInTheDocument();
  });

  test('create button should be disabled when the context size is out of range', async () => {
    render(CreateService);

    const input = await vi.waitFor(() => screen.getByLabelText('Context size input'));
    await userEvent.clear(input);
    await userEvent.type(input, '100');

    await vi.waitFor(() => {
      expect(screen.getByTitle('Create service')).toBeDisabled();
    });
  });
});

test('model with a single runtime should not display the inference runtime select', async () => {
  vi.mocked(ModelsInfoStore).modelsInfo = readable([
    { ...DUMMY_DOWNLOADED_MODEL, backends: [InferenceType.LLAMA_CPP] },
  ]);
  render(CreateService);

  const createBtn = screen.getByTitle('Create service');
  await vi.waitFor(() => {
    expect(createBtn).toBeEnabled();
  });
  expect(screen.queryByLabelText('Select Model Runtime')).not.toBeInTheDocument();
});

test('model with several runtimes should allow to select the inference runtime', async () => {
  vi.mocked(ModelsInfoStore).modelsInfo = readable([
    { ...DUMMY_DOWNLOADED_MODEL, backends: [InferenceType.LLAMA_CPP, InferenceType.OPENVINO] },
  ]);
  render(CreateService);

  const runtimeSelect = await vi.waitFor(() => screen.getByLabelText('Select Model Runtime'));
  await userEvent.click(runtimeSelect);
  await userEvent.click(screen.getByText(InferenceType.OPENVINO));

  const createBtn = screen.getByTitle('Create service');
  await vi.waitFor(() => {
    expect(createBtn).toBeEnabled();
  });
  await fireEvent.click(createBtn);
  expect(studioClient.requestCreateInferenceServer).toHaveBeenCalledWith(
    expect.objectContaining({
      backend: InferenceType.OPENVINO,
    }),
  );
});

test('runtimes without registered provider should not be selectable', async () => {
  vi.mocked(studioClient.getRegisteredProviders).mockResolvedValue([InferenceType.LLAMA_CPP]);
  vi.mocked(ModelsInfoStore).modelsInfo = readable([
    { ...DUMMY_DOWNLOADED_MODEL, backends: [InferenceType.OPENVINO, InferenceType.LLAMA_CPP] },
  ]);
  render(CreateService);

  const createBtn = screen.getByTitle('Create service');
  await vi.waitFor(() => expect(studioClient.getRegisteredProviders).toHaveBeenCalled());
  await vi.waitFor(() => {
    expect(createBtn).toBeEnabled();
  });
  expect(screen.queryByLabelText('Select Model Runtime')).not.toBeInTheDocument();

  await fireEvent.click(createBtn);
  expect(studioClient.requestCreateInferenceServer).toHaveBeenCalledWith(
    expect.objectContaining({
      backend: InferenceType.LLAMA_CPP,
    }),
  );
});
