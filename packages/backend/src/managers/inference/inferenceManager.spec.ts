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
import {
  containerEngine,
  Disposable,
  type ContainerInfo,
  type ContainerInspectInfo,
  type TelemetryLogger,
} from '@podman-desktop/api';
import type { ContainerRegistry } from '../../registries/ContainerRegistry';
import type { PodmanConnection } from '../podmanConnection';
import { beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { InferenceManager } from './inferenceManager';
import type { ModelsManager } from '../modelsManager';
import { LABEL_INFERENCE_SERVER, LABEL_INFERENCE_TYPE } from '../../utils/inferenceUtils';
import type { ModelInfo } from '@shared/models/IModelInfo';
import type { InferenceServerConfig } from '@shared/models/InferenceServerConfig';
import type { TaskRegistry } from '../../registries/TaskRegistry';
import type { InferenceProviderRegistry } from '../../registries/InferenceProviderRegistry';
import type { InferenceProvider } from '../../workers/provider/InferenceProvider';
import type { CatalogManager } from '../catalogManager';
import type { InferenceServer } from '@shared/models/IInference';
import { InferenceType } from '@shared/models/IInference';
import { VMType } from '@shared/models/IPodman';
import type { RpcExtension } from '@shared/messages/MessageProxy';
import { MSG_INFERENCE_SERVERS_UPDATE } from '@shared/Messages';
import * as randomUtils from '../../utils/randomUtils';
import type { Task } from '@shared/models/ITask';

vi.mock('../../utils/randomUtils');

const rpcExtensionMock = {
  fire: vi.fn(),
} as unknown as RpcExtension;

const containerRegistryMock = {
  onStartContainerEvent: vi.fn(),
  subscribe: vi.fn(),
} as unknown as ContainerRegistry;

const podmanConnectionMock = {
  onPodmanConnectionEvent: vi.fn(),
  findRunningContainerProviderConnection: vi.fn(),
} as unknown as PodmanConnection;

const modelsManager = {
  getLocalModelPath: vi.fn(),
  uploadModelToPodmanMachine: vi.fn(),
  isModelOnDisk: vi.fn(),
  getModelInfo: vi.fn(),
} as unknown as ModelsManager;

const telemetryMock = {
  logUsage: vi.fn(),
  logError: vi.fn(),
} as unknown as TelemetryLogger;

const taskRegistryMock = {
  createTask: vi.fn(),
  updateTask: vi.fn(),
  getTasksByLabels: vi.fn(),
} as unknown as TaskRegistry;

const inferenceProviderRegistryMock = {
  getAll: vi.fn(),
  getByType: vi.fn(),
  get: vi.fn(),
} as unknown as InferenceProviderRegistry;

const catalogManager = {
  onUpdate: vi.fn(),
} as unknown as CatalogManager;

const getInitializedInferenceManager = async (): Promise<InferenceManager> => {
  const manager = new InferenceManager(
    rpcExtensionMock,
    containerRegistryMock,
    podmanConnectionMock,
    modelsManager,
    telemetryMock,
    taskRegistryMock,
    inferenceProviderRegistryMock,
    catalogManager,
  );
  // dispose the manager after the test to stop watching the containers of its servers
  onTestFinished(() => manager.dispose());
  manager.init();
  await vi.waitUntil(manager.isInitialize.bind(manager), {
    interval: 200,
    timeout: 2000,
  });
  return manager;
};

const mockListContainers = (containers: Partial<ContainerInfo>[]): void => {
  vi.mocked(containerEngine.listContainers).mockResolvedValue(containers as unknown as ContainerInfo[]);
};

beforeEach(() => {
  vi.resetAllMocks();
  // allow the container watchers (status polling) to be disposed
  vi.mocked(Disposable.create).mockImplementation(func => ({ dispose: func }));
  vi.mocked(containerRegistryMock.subscribe).mockReturnValue({ dispose: vi.fn() });
  // Default listContainers is empty
  mockListContainers([]);
  vi.mocked(rpcExtensionMock.fire).mockResolvedValue(true);
  vi.mocked(containerEngine.inspectContainer).mockResolvedValue({
    State: {
      Status: 'running',
      Health: undefined,
    },
  } as unknown as ContainerInspectInfo);
  vi.mocked(podmanConnectionMock.findRunningContainerProviderConnection).mockReturnValue({
    name: 'Podman Machine',
    vmType: VMType.UNKNOWN,
    type: 'podman',
    status: () => 'started',
    endpoint: {
      socketPath: 'socket.sock',
    },
  });
  vi.mocked(taskRegistryMock.getTasksByLabels).mockReturnValue([]);
  vi.mocked(modelsManager.getLocalModelPath).mockReturnValue('/local/model.guff');
  vi.mocked(modelsManager.uploadModelToPodmanMachine).mockResolvedValue('/mnt/path/model.guff');
});

/**
 * Testing the initialization of the manager
 */
describe('init Inference Manager', () => {
  test('should be initialized without catalog events', async () => {
    const manager = new InferenceManager(
      rpcExtensionMock,
      containerRegistryMock,
      podmanConnectionMock,
      modelsManager,
      telemetryMock,
      taskRegistryMock,
      inferenceProviderRegistryMock,
      catalogManager,
    );
    // dispose the manager after the test to stop watching the containers of its servers
    onTestFinished(() => manager.dispose());
    manager.init();
    await vi.waitUntil(manager.isInitialize.bind(manager), {
      interval: 200,
      timeout: 2000,
    });
    expect(manager.isInitialize()).toBeTruthy();
  });

  test('should have listed containers', async () => {
    const inferenceManager = await getInitializedInferenceManager();

    expect(inferenceManager.isInitialize()).toBeTruthy();
    expect(containerEngine.listContainers).toHaveBeenCalled();
  });

  test('should ignore containers without the proper label', async () => {
    mockListContainers([
      {
        Id: 'dummyId',
      },
    ]);

    const inferenceManager = await getInitializedInferenceManager();
    expect(inferenceManager.getServers()).toHaveLength(0);
  });

  test('should have adopted the existing container', async () => {
    mockListContainers([
      {
        Id: 'dummyContainerId',
        engineId: 'dummyEngineId',
        Labels: {
          [LABEL_INFERENCE_SERVER]: '[]',
        },
      },
    ]);

    const inferenceManager = await getInitializedInferenceManager();
    expect(inferenceManager.getServers()).toStrictEqual([
      {
        connection: {
          port: -1,
        },
        container: {
          containerId: 'dummyContainerId',
          engineId: 'dummyEngineId',
        },
        health: undefined,
        models: [],
        status: 'running',
        type: expect.anything(),
        labels: {
          [LABEL_INFERENCE_SERVER]: '[]',
        },
      },
    ]);
  });

  test('should use the backend stored in the container label', async () => {
    mockListContainers([
      {
        Id: 'dummyContainerId',
        engineId: 'dummyEngineId',
        Labels: {
          [LABEL_INFERENCE_SERVER]: '[]',
          [LABEL_INFERENCE_TYPE]: InferenceType.OPENVINO,
        },
      },
    ]);

    const inferenceManager = await getInitializedInferenceManager();
    expect(inferenceManager.getServers()[0].type).toBe(InferenceType.OPENVINO);
  });

  test('should have adopted all existing container with proper label', async () => {
    mockListContainers([
      {
        Id: 'dummyContainerId-1',
        engineId: 'dummyEngineId-1',
        Labels: {
          [LABEL_INFERENCE_SERVER]: '[]',
        },
      },
      {
        Id: 'dummyContainerId-2',
        engineId: 'dummyEngineId-2',
      },
      {
        Id: 'dummyContainerId-3',
        engineId: 'dummyEngineId-3',
        Labels: {
          [LABEL_INFERENCE_SERVER]: '[]',
        },
      },
    ]);

    const inferenceManager = await getInitializedInferenceManager();
    const servers = inferenceManager.getServers();
    expect(servers).toHaveLength(2);
    expect(servers.some(server => server.container.containerId === 'dummyContainerId-1')).toBeTruthy();
    expect(servers.some(server => server.container.containerId === 'dummyContainerId-3')).toBeTruthy();
  });
});

/**
 * Testing the creation logic
 */
describe('Create Inference Server', () => {
  test('no provider available should throw an error', async () => {
    vi.mocked(inferenceProviderRegistryMock.getByType).mockReturnValue([]);

    const inferenceManager = await getInitializedInferenceManager();
    await expect(
      inferenceManager.createInferenceServer({
        inferenceProvider: undefined,
        labels: {},
        modelsInfo: [],
        port: 8888,
      }),
    ).rejects.toThrowError('no enabled provider could be found.');
  });

  test('should wait for initialization instead of failing when triggered before init completes', async () => {
    // Keep the initial refresh pending so the manager stays uninitialized.
    let resolveListContainers: ((value: ContainerInfo[]) => void) | undefined;
    vi.mocked(containerEngine.listContainers).mockReturnValue(
      new Promise<ContainerInfo[]>(resolve => {
        resolveListContainers = resolve;
      }),
    );

    const provider: InferenceProvider = {
      enabled: () => true,
      name: 'dummy-inference-provider',
      dispose: () => {},
      prePerform: vi.fn().mockResolvedValue(undefined),
      perform: vi.fn<() => InferenceServer>().mockResolvedValue({
        container: { containerId: 'dummy-container-id', engineId: 'dummy-engine-id' },
        models: [],
        status: 'running',
        type: InferenceType.LLAMA_CPP,
        connection: { port: 0 },
        labels: {},
      }),
    } as unknown as InferenceProvider;
    vi.mocked(inferenceProviderRegistryMock.get).mockReturnValue(provider);

    const manager = new InferenceManager(
      rpcExtensionMock,
      containerRegistryMock,
      podmanConnectionMock,
      modelsManager,
      telemetryMock,
      taskRegistryMock,
      inferenceProviderRegistryMock,
      catalogManager,
    );
    // dispose the manager after the test to stop watching the containers of its servers
    onTestFinished(() => manager.dispose());
    manager.init();
    expect(manager.isInitialize()).toBeFalsy();

    // Trigger creation before initialization completes: it must wait, not fail immediately.
    const createPromise = manager.createInferenceServer({
      inferenceProvider: 'dummy-inference-provider',
      labels: {},
      modelsInfo: [],
      port: 8888,
    });
    expect(provider.perform).not.toHaveBeenCalled();

    // Let initialization finish; creation should then proceed rather than having thrown.
    resolveListContainers?.([]);
    await expect(createPromise).resolves.toBeDefined();
    expect(provider.perform).toHaveBeenCalled();
  });

  test('should re-arm initialization and succeed on a later create after init gave up', async () => {
    // Initial load fails every retry -> initialization gives up and rejects.
    vi.mocked(containerEngine.listContainers).mockRejectedValue(new Error('provider unavailable'));

    const provider: InferenceProvider = {
      enabled: () => true,
      name: 'dummy-inference-provider',
      dispose: () => {},
      prePerform: vi.fn().mockResolvedValue(undefined),
      perform: vi.fn<() => InferenceServer>().mockResolvedValue({
        container: { containerId: 'dummy-container-id', engineId: 'dummy-engine-id' },
        models: [],
        status: 'running',
        type: InferenceType.LLAMA_CPP,
        connection: { port: 0 },
        labels: {},
      }),
    } as unknown as InferenceProvider;
    vi.mocked(inferenceProviderRegistryMock.get).mockReturnValue(provider);

    const manager = new InferenceManager(
      rpcExtensionMock,
      containerRegistryMock,
      podmanConnectionMock,
      modelsManager,
      telemetryMock,
      taskRegistryMock,
      inferenceProviderRegistryMock,
      catalogManager,
    );
    // dispose the manager after the test to stop watching the containers of its servers
    onTestFinished(() => manager.dispose());
    manager.init();

    // First create fails because initialization exhausted its retries (instead of hanging forever).
    await expect(
      manager.createInferenceServer({
        inferenceProvider: 'dummy-inference-provider',
        labels: {},
        modelsInfo: [],
        port: 8888,
      }),
    ).rejects.toThrowError('failed to initialize');
    expect(provider.perform).not.toHaveBeenCalled();

    // The provider recovers; a later create must re-arm initialization and succeed.
    vi.mocked(containerEngine.listContainers).mockResolvedValue([]);
    await expect(
      manager.createInferenceServer({
        inferenceProvider: 'dummy-inference-provider',
        labels: {},
        modelsInfo: [],
        port: 8888,
      }),
    ).resolves.toBeDefined();
    expect(provider.perform).toHaveBeenCalled();
  }, 15_000);

  test('a failing event-driven refresh must not reject an in-flight create waiting on init', async () => {
    // Keep the initial load pending so the create waits on it.
    let resolveListContainers: ((value: ContainerInfo[]) => void) | undefined;
    const pending = new Promise<ContainerInfo[]>(resolve => {
      resolveListContainers = resolve;
    });
    // init + the create share the first (pending) call; a later catalog refresh gets a failing call.
    vi.mocked(containerEngine.listContainers)
      .mockReturnValueOnce(pending)
      .mockRejectedValue(new Error('transient catalog refresh failure'));

    const provider: InferenceProvider = {
      enabled: () => true,
      name: 'dummy-inference-provider',
      dispose: () => {},
      prePerform: vi.fn().mockResolvedValue(undefined),
      perform: vi.fn<() => InferenceServer>().mockResolvedValue({
        container: { containerId: 'dummy-container-id', engineId: 'dummy-engine-id' },
        models: [],
        status: 'running',
        type: InferenceType.LLAMA_CPP,
        connection: { port: 0 },
        labels: {},
      }),
    } as unknown as InferenceProvider;
    vi.mocked(inferenceProviderRegistryMock.get).mockReturnValue(provider);

    const manager = new InferenceManager(
      rpcExtensionMock,
      containerRegistryMock,
      podmanConnectionMock,
      modelsManager,
      telemetryMock,
      taskRegistryMock,
      inferenceProviderRegistryMock,
      catalogManager,
    );
    // Fake timers so the secondary refresh's backoff/give-up is driven deterministically before init
    // resolves (and no stray timer leaks into later tests).
    vi.useFakeTimers();
    try {
      // dispose the manager after the test to stop watching the containers of its servers
      onTestFinished(() => manager.dispose());
      manager.init();

      const createPromise = manager.createInferenceServer({
        inferenceProvider: 'dummy-inference-provider',
        labels: {},
        modelsInfo: [],
        port: 8888,
      });
      // Let init's (pending) listContainers call happen.
      await vi.advanceTimersByTimeAsync(0);

      // A secondary, event-driven refresh fails and gives up entirely while init is still pending.
      // It is fire-and-forget, so its rejection is expected and ignored (as the real callers do).
      const eventRefresh = expect(manager['retryableRefresh'](1)).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(4000);
      await eventRefresh;
      expect(containerEngine.listContainers).toHaveBeenCalledTimes(2);

      // The pending init now succeeds: the create must resolve, unaffected by the failed refresh.
      resolveListContainers?.([]);
      await vi.advanceTimersByTimeAsync(0);
      await expect(createPromise).resolves.toBeDefined();
      expect(provider.perform).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  test('inference provider provided should use get from InferenceProviderRegistry', async () => {
    vi.mocked(inferenceProviderRegistryMock.get).mockReturnValue({
      enabled: () => false,
    } as unknown as InferenceProvider);

    const inferenceManager = await getInitializedInferenceManager();
    await expect(
      inferenceManager.createInferenceServer({
        inferenceProvider: 'dummy-inference-provider',
        labels: {},
        modelsInfo: [],
        port: 8888,
      }),
    ).rejects.toThrowError('provider requested is not enabled.');
    expect(inferenceProviderRegistryMock.get).toHaveBeenCalledWith('dummy-inference-provider');
  });

  test('selected inference provider should receive config', async () => {
    const provider: InferenceProvider = {
      enabled: () => true,
      name: 'dummy-inference-provider',
      dispose: () => {},
      prePerform: vi.fn().mockReturnValue(Promise.resolve()),
      perform: vi.fn<() => InferenceServer>().mockResolvedValue({
        container: {
          containerId: 'dummy-container-id',
          engineId: 'dummy-engine-id',
        },
        models: [],
        status: 'running',
        type: InferenceType.LLAMA_CPP,
        connection: { port: 0 },
        labels: {},
      }),
    } as unknown as InferenceProvider;
    vi.mocked(inferenceProviderRegistryMock.get).mockReturnValue(provider);

    const inferenceManager = await getInitializedInferenceManager();

    const config: InferenceServerConfig = {
      inferenceProvider: 'dummy-inference-provider',
      labels: {},
      modelsInfo: [],
      port: 8888,
    };
    const result = await inferenceManager.createInferenceServer(config);

    expect(provider.perform).toHaveBeenCalledWith(config);

    expect(result).toBe('dummy-container-id');
  });
});

describe('Create Inference Server with models supporting several backends', () => {
  const model: ModelInfo = {
    id: 'model-1',
    name: 'Model 1',
    description: '',
    backends: [InferenceType.OPENVINO, InferenceType.LLAMA_CPP],
  };

  const createProvider = (type: InferenceType, enabled: boolean): InferenceProvider =>
    ({
      type,
      enabled: () => enabled,
      prePerform: vi.fn().mockResolvedValue(undefined),
      perform: vi.fn<() => Promise<InferenceServer>>().mockResolvedValue({
        container: {
          containerId: `${type}-container-id`,
          engineId: 'dummy-engine-id',
        },
        models: [model],
        status: 'running',
        type,
        connection: { port: 0 },
        labels: {},
      }),
    }) as unknown as InferenceProvider;

  let providers: Record<string, InferenceProvider>;
  const mockProviders = (enabled: { [key in InferenceType]?: boolean }): void => {
    providers = Object.fromEntries(
      Object.entries(enabled).map(([type, isEnabled]) => [type, createProvider(type as InferenceType, isEnabled)]),
    );
    vi.mocked(inferenceProviderRegistryMock.getByType).mockImplementation(type =>
      providers[type] ? [providers[type]] : [],
    );
  };

  test('backend not supported by the models should throw an error', async () => {
    mockProviders({ [InferenceType.WHISPER_CPP]: true });
    const inferenceManager = await getInitializedInferenceManager();
    await expect(
      inferenceManager.createInferenceServer({
        labels: {},
        modelsInfo: [model],
        port: 8888,
        backend: InferenceType.WHISPER_CPP,
      }),
    ).rejects.toThrow('backend whisper-cpp is not supported by the models.');
  });

  test('requested backend should be used and stored in the labels', async () => {
    mockProviders({ [InferenceType.OPENVINO]: true, [InferenceType.LLAMA_CPP]: true });
    const inferenceManager = await getInitializedInferenceManager();
    const result = await inferenceManager.createInferenceServer({
      labels: { trackingId: 'tracking-1' },
      modelsInfo: [model],
      port: 8888,
      backend: InferenceType.LLAMA_CPP,
    });

    expect(result).toBe('llama-cpp-container-id');
    expect(providers[InferenceType.OPENVINO].perform).not.toHaveBeenCalled();
    expect(providers[InferenceType.LLAMA_CPP].perform).toHaveBeenCalledWith(
      expect.objectContaining({
        labels: {
          trackingId: 'tracking-1',
          [LABEL_INFERENCE_TYPE]: InferenceType.LLAMA_CPP,
        },
      }),
    );
  });

  test('without backend requested, the first backend of the models should be used', async () => {
    mockProviders({ [InferenceType.OPENVINO]: true, [InferenceType.LLAMA_CPP]: true });
    const inferenceManager = await getInitializedInferenceManager();
    const result = await inferenceManager.createInferenceServer({
      labels: {},
      modelsInfo: [model],
      port: 8888,
    });

    expect(result).toBe('openvino-container-id');
  });

  test('without backend requested, the next backend should be used if the first one is not enabled', async () => {
    mockProviders({ [InferenceType.OPENVINO]: false, [InferenceType.LLAMA_CPP]: true });
    const inferenceManager = await getInitializedInferenceManager();
    const result = await inferenceManager.createInferenceServer({
      labels: {},
      modelsInfo: [model],
      port: 8888,
    });

    expect(result).toBe('llama-cpp-container-id');
  });

  test('requested backend not enabled should throw an error', async () => {
    mockProviders({ [InferenceType.OPENVINO]: false, [InferenceType.LLAMA_CPP]: true });
    const inferenceManager = await getInitializedInferenceManager();
    await expect(
      inferenceManager.createInferenceServer({
        labels: {},
        modelsInfo: [model],
        port: 8888,
        backend: InferenceType.OPENVINO,
      }),
    ).rejects.toThrow('no enabled provider could be found.');
  });

  test('requested provider not running the requested backend should throw an error', async () => {
    mockProviders({ [InferenceType.OPENVINO]: true, [InferenceType.LLAMA_CPP]: true });
    vi.mocked(inferenceProviderRegistryMock.get).mockReturnValue(providers[InferenceType.OPENVINO]);
    const inferenceManager = await getInitializedInferenceManager();
    await expect(
      inferenceManager.createInferenceServer({
        labels: {},
        modelsInfo: [model],
        port: 8888,
        inferenceProvider: 'OpenVINO',
        backend: InferenceType.LLAMA_CPP,
      }),
    ).rejects.toThrow('provider OpenVINO does not support the backend llama-cpp.');
    expect(providers[InferenceType.OPENVINO].perform).not.toHaveBeenCalled();
  });

  test('requested provider should be used and its backend stored in the labels', async () => {
    mockProviders({ [InferenceType.OPENVINO]: true, [InferenceType.LLAMA_CPP]: true });
    vi.mocked(inferenceProviderRegistryMock.get).mockReturnValue(providers[InferenceType.LLAMA_CPP]);
    const inferenceManager = await getInitializedInferenceManager();
    const result = await inferenceManager.createInferenceServer({
      labels: {},
      modelsInfo: [model],
      port: 8888,
      inferenceProvider: 'LLama-cpp',
    });

    expect(result).toBe('llama-cpp-container-id');
    expect(providers[InferenceType.LLAMA_CPP].perform).toHaveBeenCalledWith(
      expect.objectContaining({
        labels: { [LABEL_INFERENCE_TYPE]: InferenceType.LLAMA_CPP },
      }),
    );
  });

  test('getPreferredBackend should only consider the allowed backends', async () => {
    mockProviders({ [InferenceType.OPENVINO]: true, [InferenceType.LLAMA_CPP]: true });
    const inferenceManager = await getInitializedInferenceManager();

    expect(inferenceManager.getPreferredBackend([model])).toBe(InferenceType.OPENVINO);
    expect(inferenceManager.getPreferredBackend([model], [InferenceType.LLAMA_CPP])).toBe(InferenceType.LLAMA_CPP);
    expect(inferenceManager.getPreferredBackend([model], [InferenceType.WHISPER_CPP])).toBeUndefined();
  });

  test('findServerByModel should return the server of the model whatever its backend', async () => {
    mockProviders({ [InferenceType.OPENVINO]: true, [InferenceType.LLAMA_CPP]: true });
    mockListContainers([
      {
        Id: 'openvino-container-id',
        engineId: 'dummyEngineId',
        Labels: {
          [LABEL_INFERENCE_SERVER]: JSON.stringify([model.id]),
          [LABEL_INFERENCE_TYPE]: InferenceType.OPENVINO,
        },
      },
    ]);
    vi.mocked(modelsManager.isModelOnDisk).mockReturnValue(true);
    vi.mocked(modelsManager.getModelInfo).mockReturnValue(model);

    const inferenceManager = await getInitializedInferenceManager();
    expect(inferenceManager.findServerByModel(model)?.container.containerId).toBe('openvino-container-id');
    expect(inferenceManager.findServerByModel(model, [InferenceType.OPENVINO])?.container.containerId).toBe(
      'openvino-container-id',
    );
    // a model is served by a single inference server
    expect(inferenceManager.findServerByModel(model, [InferenceType.LLAMA_CPP])?.container.containerId).toBe(
      'openvino-container-id',
    );
    expect(() => inferenceManager.findServerByModel(model, [InferenceType.WHISPER_CPP])).toThrow(
      'no enabled provider could be found.',
    );
  });
});

/**
 * Testing the starting logic
 */
describe('Start Inference Server', () => {
  test('containerId unknown', async () => {
    const inferenceManager = await getInitializedInferenceManager();
    await expect(inferenceManager.startInferenceServer('unknownContainerId')).rejects.toThrowError(
      'cannot find a corresponding server for container id unknownContainerId.',
    );
  });

  test('valid containerId', async () => {
    mockListContainers([
      {
        Id: 'dummyId',
        engineId: 'dummyEngineId',
        Labels: {
          [LABEL_INFERENCE_SERVER]: '[]',
        },
      },
    ]);
    const inferenceManager = await getInitializedInferenceManager();
    await inferenceManager.startInferenceServer('dummyId');

    expect(containerEngine.startContainer).toHaveBeenCalledWith('dummyEngineId', 'dummyId');

    const servers = inferenceManager.getServers();
    expect(servers).toHaveLength(1);
    expect(servers[0].status).toBe('running');
  });

  test('should wait for initialization instead of failing when triggered before init completes', async () => {
    // Keep the initial load pending so the manager stays uninitialized; resolve with a known server.
    let resolveListContainers: ((value: ContainerInfo[]) => void) | undefined;
    vi.mocked(containerEngine.listContainers).mockReturnValue(
      new Promise<ContainerInfo[]>(resolve => {
        resolveListContainers = resolve;
      }),
    );

    const manager = new InferenceManager(
      rpcExtensionMock,
      containerRegistryMock,
      podmanConnectionMock,
      modelsManager,
      telemetryMock,
      taskRegistryMock,
      inferenceProviderRegistryMock,
      catalogManager,
    );
    // dispose the manager after the test to stop watching the containers of its servers
    onTestFinished(() => manager.dispose());
    manager.init();
    expect(manager.isInitialize()).toBeFalsy();

    const startPromise = manager.startInferenceServer('dummyId');
    expect(containerEngine.startContainer).not.toHaveBeenCalled();

    // Let initialization finish with a matching server; start should then proceed rather than throwing.
    resolveListContainers?.([
      {
        Id: 'dummyId',
        engineId: 'dummyEngineId',
        Labels: { [LABEL_INFERENCE_SERVER]: '[]' },
      },
    ] as unknown as ContainerInfo[]);
    await expect(startPromise).resolves.toBeUndefined();
    expect(containerEngine.startContainer).toHaveBeenCalledWith('dummyEngineId', 'dummyId');
  });
});

/**
 * Testing the stopping logic
 */
describe('Stop Inference Server', () => {
  test('containerId unknown', async () => {
    const inferenceManager = await getInitializedInferenceManager();
    await expect(inferenceManager.stopInferenceServer('unknownContainerId')).rejects.toThrowError(
      'cannot find a corresponding server for container id unknownContainerId.',
    );
  });

  test('valid containerId', async () => {
    mockListContainers([
      {
        Id: 'dummyId',
        engineId: 'dummyEngineId',
        Labels: {
          [LABEL_INFERENCE_SERVER]: '[]',
        },
      },
    ]);
    const inferenceManager = await getInitializedInferenceManager();
    await inferenceManager.stopInferenceServer('dummyId');

    expect(containerEngine.stopContainer).toHaveBeenCalledWith('dummyEngineId', 'dummyId');

    const servers = inferenceManager.getServers();
    expect(servers).toHaveLength(1);
    expect(servers[0].status).toBe('stopped');
  });
});

describe('Delete Inference Server', () => {
  test('containerId unknown', async () => {
    const inferenceManager = await getInitializedInferenceManager();
    await expect(inferenceManager.deleteInferenceServer('unknownContainerId')).rejects.toThrowError(
      'cannot find a corresponding server for container id unknownContainerId.',
    );
  });

  test('valid running containerId', async () => {
    mockListContainers([
      {
        Id: 'dummyId',
        engineId: 'dummyEngineId',
        Labels: {
          [LABEL_INFERENCE_SERVER]: '[]',
        },
      },
    ]);
    const inferenceManager = await getInitializedInferenceManager();
    await inferenceManager.deleteInferenceServer('dummyId');

    expect(containerEngine.stopContainer).toHaveBeenCalledWith('dummyEngineId', 'dummyId');
    expect(containerEngine.deleteContainer).toHaveBeenCalledWith('dummyEngineId', 'dummyId');

    const servers = inferenceManager.getServers();
    expect(servers).toHaveLength(0);
  });

  test('valid stopped containerId', async () => {
    mockListContainers([
      {
        Id: 'dummyId',
        engineId: 'dummyEngineId',
        Labels: {
          [LABEL_INFERENCE_SERVER]: '[]',
        },
      },
    ]);
    vi.mocked(containerEngine.inspectContainer).mockResolvedValue({
      State: {
        Status: 'stopped',
        Health: undefined,
      },
    } as unknown as ContainerInspectInfo);

    const inferenceManager = await getInitializedInferenceManager();
    await inferenceManager.deleteInferenceServer('dummyId');

    expect(containerEngine.stopContainer).not.toHaveBeenCalled();
    expect(containerEngine.deleteContainer).toHaveBeenCalledWith('dummyEngineId', 'dummyId');

    const servers = inferenceManager.getServers();
    expect(servers).toHaveLength(0);
  });
});

describe('Request Create Inference Server', () => {
  beforeEach(() => {
    vi.mocked(randomUtils.getRandomString).mockReturnValue('random123');
  });

  test('Should return unique string identifier', async () => {
    const inferenceManager = await getInitializedInferenceManager();
    const identifier = inferenceManager.requestCreateInferenceServer({
      port: 8888,
      providerId: 'test@providerId',
      image: 'quay.io/bootsy/playground:v0',
      modelsInfo: [
        {
          id: 'dummyModelId',
          file: {
            file: 'dummyFile',
            path: 'dummyPath',
          },
        },
      ],
    } as unknown as InferenceServerConfig);
    expect(identifier).toBeDefined();
    expect(typeof identifier).toBe('string');
  });

  test('Task registry should have tasks matching unique identifier provided', async () => {
    const inferenceManager = await getInitializedInferenceManager();
    const identifier = inferenceManager.requestCreateInferenceServer({
      port: 8888,
      providerId: 'test@providerId',
      image: 'quay.io/bootsy/playground:v0',
      modelsInfo: [
        {
          id: 'dummyModelId',
          file: {
            file: 'dummyFile',
            path: 'dummyPath',
          },
        },
      ],
    } as unknown as InferenceServerConfig);

    expect(taskRegistryMock.createTask).toHaveBeenNthCalledWith(1, 'Creating Inference server', 'loading', {
      trackingId: identifier,
    });
  });

  test('all children tasks should be set as error when one fails', async () => {
    const inferenceManager = await getInitializedInferenceManager();
    vi.mocked(taskRegistryMock.createTask).mockReturnValue({
      id: 'task1',
      name: 'Task 1',
      state: 'loading',
    });
    vi.spyOn(inferenceManager, 'createInferenceServer');
    const otherTasks: Task[] = [
      {
        id: 'subtask1',
        name: 'Sub task 1',
        state: 'loading',
      },
      {
        id: 'subtask2',
        name: 'Sub task 2',
        state: 'loading',
      },
      {
        id: 'subtask3',
        name: 'Sub task 3',
        state: 'error',
      },
    ];
    vi.mocked(taskRegistryMock.getTasksByLabels).mockReturnValue(otherTasks);
    vi.mocked(inferenceManager.createInferenceServer).mockRejectedValue('an error');
    inferenceManager.requestCreateInferenceServer({
      port: 8888,
      providerId: 'test@providerId',
      image: 'quay.io/bootsy/playground:v0',
      modelsInfo: [
        {
          id: 'dummyModelId',
          file: {
            file: 'dummyFile',
            path: 'dummyPath',
          },
        },
      ],
    } as unknown as InferenceServerConfig);
    await vi.waitFor(() => {
      expect(taskRegistryMock.updateTask).toHaveBeenCalledTimes(3);
    });
    expect(taskRegistryMock.updateTask).toHaveBeenNthCalledWith(1, { ...otherTasks[0], state: 'error' });
    expect(taskRegistryMock.updateTask).toHaveBeenNthCalledWith(2, { ...otherTasks[1], state: 'error' });
    expect(taskRegistryMock.updateTask).toHaveBeenNthCalledWith(3, {
      error: 'Something went wrong while trying to create an inference server an error.',
      id: 'task1',
      name: 'Task 1',
      state: 'error',
    });
  });
});

describe('containerRegistry events', () => {
  test('container die event', async () => {
    mockListContainers([
      {
        Id: 'dummyId',
        engineId: 'dummyEngineId',
        Labels: {
          [LABEL_INFERENCE_SERVER]: '[]',
        },
      },
    ]);
    const disposableMock = vi.fn();
    const deferred = new Promise<(status: string) => void>((resolve, reject) => {
      vi.mocked(containerRegistryMock.subscribe).mockImplementation((containerId, listener) => {
        if (containerId !== 'dummyId') reject(new Error('invalid container id'));
        else resolve(listener);
        return {
          dispose: disposableMock,
        };
      });
    });

    const inferenceManager = await getInitializedInferenceManager();
    const listener = await deferred;

    const server = inferenceManager.get('dummyId');
    expect(server?.status).toBe('running');
    expect(containerEngine.inspectContainer).toHaveBeenCalledOnce();

    vi.mocked(containerEngine.inspectContainer).mockResolvedValue({
      State: {
        Status: 'stopped',
        Health: undefined,
      },
    } as unknown as ContainerInspectInfo);

    listener('die');

    await vi.waitFor(() => {
      expect(inferenceManager.get('dummyId')?.status).toBe('stopped');
      expect(containerEngine.inspectContainer).toHaveBeenCalledTimes(2);
    });

    // we should not have disposed the subscriber, as the container is only stopped, not removed
    expect(disposableMock).not.toHaveBeenCalled();
  });

  test('container remove event', async () => {
    mockListContainers([
      {
        Id: 'dummyId',
        engineId: 'dummyEngineId',
        Labels: {
          [LABEL_INFERENCE_SERVER]: '[]',
        },
      },
    ]);
    const disposableMock = vi.fn();
    const deferred = new Promise<(status: string) => void>((resolve, reject) => {
      vi.mocked(containerRegistryMock.subscribe).mockImplementation((containerId, listener) => {
        if (containerId !== 'dummyId') reject(new Error('invalid container id'));
        else resolve(listener);
        return {
          dispose: disposableMock,
        };
      });
    });

    const inferenceManager = await getInitializedInferenceManager();
    const listener = await deferred;

    const server = inferenceManager.get('dummyId');
    expect(server?.status).toBe('running');

    listener('remove');

    await vi.waitFor(() => {
      expect(inferenceManager.get('dummyId')).toBeUndefined();
    });

    // we should have disposed the subscriber, as the container is removed
    expect(disposableMock).toHaveBeenCalled();
  });
});

describe('transition statuses', () => {
  test('stopping an inference server should first set status to stopping', async () => {
    mockListContainers([
      {
        Id: 'dummyId',
        engineId: 'dummyEngineId',
        Labels: {
          [LABEL_INFERENCE_SERVER]: '[]',
        },
      },
    ]);
    vi.mocked(containerEngine.inspectContainer).mockResolvedValue({
      State: {
        Status: 'running',
        Health: undefined,
      },
    } as unknown as ContainerInspectInfo);

    const inferenceManager = await getInitializedInferenceManager();
    await inferenceManager.stopInferenceServer('dummyId');

    // first called with stopping status
    expect(rpcExtensionMock.fire).toHaveBeenCalledWith(MSG_INFERENCE_SERVERS_UPDATE, [
      {
        connection: expect.anything(),
        container: expect.anything(),
        models: expect.anything(),
        health: undefined,
        status: 'stopping',
        type: expect.anything(),
        labels: expect.anything(),
      },
    ]);

    // finally have been called with status stopped
    expect(rpcExtensionMock.fire).toHaveBeenCalledWith(MSG_INFERENCE_SERVERS_UPDATE, [
      {
        connection: expect.anything(),
        container: expect.anything(),
        models: expect.anything(),
        health: undefined,
        status: 'stopped',
        type: expect.anything(),
        labels: expect.anything(),
      },
    ]);
  });

  test('deleting an inference server should first set status to stopping', async () => {
    mockListContainers([
      {
        Id: 'dummyId',
        engineId: 'dummyEngineId',
        Labels: {
          [LABEL_INFERENCE_SERVER]: '[]',
        },
      },
    ]);
    vi.mocked(containerEngine.inspectContainer).mockResolvedValue({
      State: {
        Status: 'running',
        Health: undefined,
      },
    } as unknown as ContainerInspectInfo);

    const inferenceManager = await getInitializedInferenceManager();
    await inferenceManager.deleteInferenceServer('dummyId');

    expect(rpcExtensionMock.fire).toHaveBeenCalledWith(MSG_INFERENCE_SERVERS_UPDATE, [
      {
        connection: expect.anything(),
        container: expect.anything(),
        models: expect.anything(),
        health: undefined,
        status: 'deleting',
        type: expect.anything(),
        labels: expect.anything(),
      },
    ]);
  });

  test('starting an inference server should first set status to stopping', async () => {
    mockListContainers([
      {
        Id: 'dummyId',
        engineId: 'dummyEngineId',
        Labels: {
          [LABEL_INFERENCE_SERVER]: '[]',
        },
      },
    ]);
    vi.mocked(containerEngine.inspectContainer).mockResolvedValue({
      State: {
        Status: 'stopped',
        Health: undefined,
      },
    } as unknown as ContainerInspectInfo);

    const inferenceManager = await getInitializedInferenceManager();
    await inferenceManager.startInferenceServer('dummyId');

    // first status must be set to starting
    expect(rpcExtensionMock.fire).toHaveBeenCalledWith(MSG_INFERENCE_SERVERS_UPDATE, [
      {
        connection: expect.anything(),
        container: expect.anything(),
        models: expect.anything(),
        health: undefined,
        status: 'starting',
        type: expect.anything(),
        labels: expect.anything(),
      },
    ]);

    // on success it should have been set to running
    expect(rpcExtensionMock.fire).toHaveBeenCalledWith(MSG_INFERENCE_SERVERS_UPDATE, [
      {
        connection: expect.anything(),
        container: expect.anything(),
        models: expect.anything(),
        health: undefined,
        status: 'running',
        type: expect.anything(),
        labels: expect.anything(),
      },
    ]);
  });
});
