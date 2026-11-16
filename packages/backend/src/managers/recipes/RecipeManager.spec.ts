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
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { TaskRegistry } from '../../registries/TaskRegistry';
import type { BuilderManager } from './BuilderManager';
import type { GitManager } from '../gitManager';
import type { LocalRepositoryRegistry } from '../../registries/LocalRepositoryRegistry';
import { RecipeManager } from './RecipeManager';
import { containerEngine, type ContainerProviderConnection, type TelemetryLogger } from '@podman-desktop/api';
import type { Recipe } from '@shared/models/IRecipe';
import type { Stats } from 'node:fs';
import { existsSync, statSync } from 'node:fs';
import { AIConfigFormat, parseYamlFile } from '../../models/AIConfig';
import { goarch } from '../../utils/arch';
import { VMType } from '@shared/models/IPodman';
import { InferenceManager } from '../inference/inferenceManager';
import type { ModelInfo } from '@shared/models/IModelInfo';
import type { ApplicationOptions } from '../../models/ApplicationOptions';
import { type InferenceServer, InferenceType } from '@shared/models/IInference';
import type { RpcExtension } from '@shared/messages/MessageProxy';
import type { ContainerRegistry } from '../../registries/ContainerRegistry';
import type { PodmanConnection } from '../podmanConnection';
import type { ModelsManager } from '../modelsManager';
import type { InferenceProviderRegistry } from '../../registries/InferenceProviderRegistry';
import type { CatalogManager } from '../catalogManager';

const taskRegistryMock = {
  createTask: vi.fn(),
  updateTask: vi.fn(),
} as unknown as TaskRegistry;

const builderManagerMock = {
  build: vi.fn(),
} as unknown as BuilderManager;

const gitManagerMock = {
  processCheckout: vi.fn(),
} as unknown as GitManager;

const localRepositoriesMock = {
  register: vi.fn(),
} as unknown as LocalRepositoryRegistry;

const inferenceManagerMock = new InferenceManager(
  {} as RpcExtension,
  {} as ContainerRegistry,
  {} as PodmanConnection,
  {} as ModelsManager,
  {} as TelemetryLogger,
  taskRegistryMock,
  {} as InferenceProviderRegistry,
  {} as CatalogManager,
);

const recipeMock: Recipe = {
  id: 'recipe-test',
  name: 'Test Recipe',
  categories: [],
  description: 'test recipe description',
  repository: 'http://test-repository.test',
  readme: 'test recipe readme',
};

const connectionMock: ContainerProviderConnection = {
  name: 'Podman Machine',
  vmType: VMType.UNKNOWN,
} as unknown as ContainerProviderConnection;

const modelInfoMock: ModelInfo = {
  id: 'modelId',
  name: 'Model',
  description: 'model to test',
} as unknown as ModelInfo;

vi.mock('../../models/AIConfig', () => ({
  AIConfigFormat: {
    CURRENT: 'current',
  },
  parseYamlFile: vi.fn(),
}));

vi.mock('node:fs', () => ({
  existsSync: vi.fn(),
  statSync: vi.fn(),
}));

vi.mock('../inference/inferenceManager');

vi.mock('../../utils/arch', () => ({
  goarch: vi.fn(),
}));

vi.mock('../../utils/ports', () => ({
  getFreeRandomPort: vi.fn(),
}));

beforeEach(() => {
  vi.resetAllMocks();

  vi.mocked(containerEngine.listImages).mockResolvedValue([]);
  vi.mocked(taskRegistryMock.createTask).mockImplementation((name, state, labels) => ({
    name,
    state,
    labels,
    id: 'fake-task',
  }));

  vi.mocked(existsSync).mockReturnValue(true);
  vi.mocked(statSync).mockReturnValue({
    isDirectory: () => true,
  } as unknown as Stats);

  vi.mocked(parseYamlFile).mockReturnValue({
    version: AIConfigFormat.CURRENT,
    application: {
      containers: [
        {
          arch: ['dummy-arch'],
          modelService: false,
          name: 'test-container',
          gpu_env: [],
          contextdir: '.',
        },
      ],
    },
  });

  vi.mocked(goarch).mockReturnValue('dummy-arch');
});

async function getInitializedRecipeManager(): Promise<RecipeManager> {
  const manager = new RecipeManager(
    'test-app-user-directory',
    gitManagerMock,
    taskRegistryMock,
    builderManagerMock,
    localRepositoriesMock,
    inferenceManagerMock,
  );
  manager.init();
  return manager;
}

describe('cloneRecipe', () => {
  test('error in checkout should set the task to error and propagate it', async () => {
    vi.mocked(gitManagerMock.processCheckout).mockRejectedValue(new Error('clone error'));

    const manager = await getInitializedRecipeManager();

    await expect(() => {
      return manager.cloneRecipe(recipeMock);
    }).rejects.toThrowError('clone error');

    expect(taskRegistryMock.updateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        state: 'error',
      }),
    );
  });

  test('labels should be propagated', async () => {
    const manager = await getInitializedRecipeManager();
    await manager.cloneRecipe(recipeMock, {
      'test-label': 'test-value',
    });

    expect(gitManagerMock.processCheckout).toHaveBeenCalledWith({
      repository: recipeMock.repository,
      ref: recipeMock.ref,
      targetDirectory: expect.any(String),
    });

    expect(taskRegistryMock.createTask).toHaveBeenCalledWith('Checking out repository', 'loading', {
      'test-label': 'test-value',
      'recipe-id': recipeMock.id,
      git: 'checkout',
    });

    expect(localRepositoriesMock.register).toHaveBeenCalledWith({
      path: expect.any(String),
      sourcePath: expect.any(String),
      labels: {
        'recipe-id': recipeMock.id,
      },
    });
  });
});

describe.each([true, false])('buildRecipe, with model is %o', withModel => {
  let applicationOptions: ApplicationOptions;
  beforeEach(() => {
    applicationOptions = withModel
      ? {
          connection: connectionMock,
          recipe: recipeMock,
          model: modelInfoMock,
        }
      : {
          connection: connectionMock,
          recipe: recipeMock,
        };
  });
  test('error in build propagate it', async () => {
    vi.mocked(builderManagerMock.build).mockRejectedValue(new Error('build error'));

    const manager = await getInitializedRecipeManager();

    await expect(() => {
      return manager.buildRecipe(applicationOptions);
    }).rejects.toThrowError('build error');
  });

  test('labels should be propagated', async () => {
    const manager = await getInitializedRecipeManager();

    await manager.buildRecipe(applicationOptions, {
      'test-label': 'test-value',
    });

    expect(taskRegistryMock.createTask).toHaveBeenCalledWith('Loading configuration', 'loading', {
      'test-label': 'test-value',
      'recipe-id': recipeMock.id,
    });

    expect(builderManagerMock.build).toHaveBeenCalledWith(
      connectionMock,
      recipeMock,
      [
        {
          arch: ['dummy-arch'],
          modelService: false,
          name: 'test-container',
          gpu_env: [],
          contextdir: '.',
        },
      ],
      expect.any(String),
      {
        'test-label': 'test-value',
        'recipe-id': recipeMock.id,
      },
    );
  });
});

describe('buildRecipe with inference server', () => {
  const inferenceServerMock = {
    status: 'running',
    container: { containerId: 'inference-container' },
  } as unknown as InferenceServer;

  test.each<[string, string[] | undefined, string[], boolean]>([
    ['single matching backend', ['llama-cpp'], ['llama-cpp'], true],
    ['one of several backends', ['openvino', 'llama-cpp'], ['llama-cpp'], true],
    ['no matching backend', ['openvino', 'whisper-cpp'], ['llama-cpp'], false],
    ['no backends', undefined, ['llama-cpp'], false],
    ['second backend of the model matching', ['openvino'], ['llama-cpp', 'openvino'], true],
    ['no matching backend among several model backends', ['whisper-cpp'], ['llama-cpp', 'openvino'], false],
  ])('%s', async (_, recipeBackends, modelBackends, useInferenceServer) => {
    // the existing server runs the preferred backend among the allowed ones
    vi.mocked(inferenceManagerMock.findServerByModel).mockImplementation((_model, allowed) => ({
      ...inferenceServerMock,
      type: allowed?.[0] as InferenceType,
    }));

    const manager = await getInitializedRecipeManager();

    const result = await manager.buildRecipe({
      connection: connectionMock,
      recipe: { ...recipeMock, backends: recipeBackends },
      model: { ...modelInfoMock, backends: modelBackends },
    });

    if (useInferenceServer) {
      expect(inferenceManagerMock.findServerByModel).toHaveBeenCalled();
      expect(result.inferenceServer?.container.containerId).toBe('inference-container');
    } else {
      expect(inferenceManagerMock.findServerByModel).not.toHaveBeenCalled();
      expect(result.inferenceServer).toBeUndefined();
    }
  });

  test.each<[string, string[], string[], string[], InferenceType]>([
    [
      'preferred backend of the model supported by the recipe',
      ['llama-cpp'],
      ['openvino', 'llama-cpp'],
      ['llama-cpp'],
      InferenceType.LLAMA_CPP,
    ],
    [
      'second backend of the model supported by the recipe',
      ['openvino'],
      ['llama-cpp', 'openvino'],
      ['openvino'],
      InferenceType.OPENVINO,
    ],
    [
      'backends in common restricted to the preferred order of the model',
      ['openvino', 'llama-cpp'],
      ['llama-cpp', 'openvino'],
      ['llama-cpp', 'openvino'],
      InferenceType.LLAMA_CPP,
    ],
  ])(
    'inference server should be created with the %s',
    async (_, recipeBackends, modelBackends, expectedAllowed, expectedBackend) => {
      vi.mocked(inferenceManagerMock.findServerByModel).mockReturnValue(undefined);
      vi.mocked(inferenceManagerMock.getPreferredBackend).mockReturnValue(expectedBackend);
      vi.mocked(inferenceManagerMock.createInferenceServer).mockResolvedValue('inference-container');
      vi.mocked(inferenceManagerMock.get).mockReturnValue(inferenceServerMock);

      const manager = await getInitializedRecipeManager();
      const model = { ...modelInfoMock, backends: modelBackends };

      const result = await manager.buildRecipe({
        connection: connectionMock,
        recipe: { ...recipeMock, backends: recipeBackends },
        model,
      });

      expect(inferenceManagerMock.findServerByModel).toHaveBeenCalledWith(model, expectedAllowed);
      expect(inferenceManagerMock.getPreferredBackend).toHaveBeenCalledWith([model], expectedAllowed);
      expect(inferenceManagerMock.createInferenceServer).toHaveBeenCalledWith(
        expect.objectContaining({ modelsInfo: [model], backend: expectedBackend }),
      );
      expect(result.inferenceServer).toBe(inferenceServerMock);
    },
  );

  test('existing inference server running a backend not supported by the recipe should be rejected', async () => {
    vi.mocked(inferenceManagerMock.findServerByModel).mockReturnValue({
      ...inferenceServerMock,
      type: InferenceType.OPENVINO,
    });

    const manager = await getInitializedRecipeManager();

    await expect(
      manager.buildRecipe({
        connection: connectionMock,
        recipe: { ...recipeMock, backends: ['llama-cpp'] },
        model: { ...modelInfoMock, backends: ['openvino', 'llama-cpp'] },
      }),
    ).rejects.toThrow('the model Model is already served by an inference server running openvino');

    expect(inferenceManagerMock.createInferenceServer).not.toHaveBeenCalled();
    expect(inferenceManagerMock.startInferenceServer).not.toHaveBeenCalled();
    expect(builderManagerMock.build).not.toHaveBeenCalled();
    expect(taskRegistryMock.updateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Starting Inference server',
        state: 'error',
        error: expect.stringContaining('already served by an inference server running openvino'),
      }),
    );
  });

  test('stopped inference server running a backend supported by the recipe should be started and reused', async () => {
    vi.mocked(inferenceManagerMock.findServerByModel).mockReturnValue({
      ...inferenceServerMock,
      status: 'stopped',
      type: InferenceType.LLAMA_CPP,
    });

    const manager = await getInitializedRecipeManager();

    const result = await manager.buildRecipe({
      connection: connectionMock,
      recipe: { ...recipeMock, backends: ['llama-cpp'] },
      model: { ...modelInfoMock, backends: ['openvino', 'llama-cpp'] },
    });

    expect(inferenceManagerMock.createInferenceServer).not.toHaveBeenCalled();
    expect(inferenceManagerMock.startInferenceServer).toHaveBeenCalledWith('inference-container');
    expect(result.inferenceServer?.type).toBe(InferenceType.LLAMA_CPP);
  });

  test.each<[string, string[], InferenceType]>([
    ['selected backend supported by the recipe should be used', ['llama-cpp', 'openvino'], InferenceType.OPENVINO],
    ['selected backend not supported by the recipe should be ignored', ['llama-cpp'], InferenceType.LLAMA_CPP],
  ])('%s', async (_, recipeBackends, expected) => {
    vi.mocked(inferenceManagerMock.findServerByModel).mockReturnValue(undefined);
    vi.mocked(inferenceManagerMock.getPreferredBackend).mockReturnValue(InferenceType.LLAMA_CPP);
    vi.mocked(inferenceManagerMock.createInferenceServer).mockResolvedValue('inference-container');
    vi.mocked(inferenceManagerMock.get).mockReturnValue(inferenceServerMock);

    const manager = await getInitializedRecipeManager();
    const model = { ...modelInfoMock, backends: ['llama-cpp', 'openvino'] };

    await manager.buildRecipe({
      connection: connectionMock,
      recipe: { ...recipeMock, backends: recipeBackends },
      model,
      backend: InferenceType.OPENVINO,
    });

    expect(inferenceManagerMock.createInferenceServer).toHaveBeenCalledWith(
      expect.objectContaining({
        backend: expected,
      }),
    );
  });
});
