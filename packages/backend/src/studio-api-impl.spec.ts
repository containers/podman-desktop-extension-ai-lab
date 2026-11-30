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

/* eslint-disable @typescript-eslint/no-explicit-any */

import { beforeEach, expect, test, vi, describe } from 'vitest';
import content from './tests/ai-test.json';
import type { ApplicationManager } from './managers/application/applicationManager';
import { StudioApiImpl } from './studio-api-impl';
import type { InferenceManager } from './managers/inference/inferenceManager';
import type { ContainerProviderConnection, ProviderContainerConnection, TelemetryLogger } from '@podman-desktop/api';
import { window, EventEmitter, navigation } from '@podman-desktop/api';
import { CatalogManager } from './managers/catalogManager';
import type { ModelsManager } from './managers/modelsManager';
import { timeout } from './utils/utils';
import type { TaskRegistry } from './registries/TaskRegistry';
import { LocalRepositoryRegistry } from './registries/LocalRepositoryRegistry';
import type { Recipe } from '@shared/models/IRecipe';
import type { PlaygroundV2Manager } from './managers/playgroundV2Manager';
import type { SnippetManager } from './managers/SnippetManager';
import type { ModelInfo } from '@shared/models/IModelInfo';
import type { CancellationTokenRegistry } from './registries/CancellationTokenRegistry';
import path from 'node:path';
import type { LocalModelImportInfo } from '@shared/models/ILocalModelInfo';
import * as podman from './utils/podman';
import type { ConfigurationRegistry } from './registries/ConfigurationRegistry';
import type { RecipeManager } from './managers/recipes/RecipeManager';
import type { PodmanConnection } from './managers/podmanConnection';
import type { NavigationRegistry } from './registries/NavigationRegistry';
import type { RpcExtension } from '@shared/messages/MessageProxy';

vi.mock('node:path');

vi.mock('./ai.json', () => {
  return {
    default: content,
  };
});

vi.mock('node:fs', () => {
  return {
    existsSync: vi.fn(),
    promises: {
      readFile: vi.fn(),
    },
  };
});

const mocks = vi.hoisted(() => ({
  withProgressMock: vi.fn(),
  showWarningMessageMock: vi.fn(),
  deleteApplicationMock: vi.fn(),
  uriFileMock: vi.fn(),
  openExternalMock: vi.fn(),
}));

vi.mock('@podman-desktop/api', async () => {
  return {
    EventEmitter: vi.fn(),
    window: {
      withProgress: mocks.withProgressMock,
      showWarningMessage: mocks.showWarningMessageMock,
      showErrorMessage: vi.fn(),
      showOpenDialog: vi.fn(),
    },
    ProgressLocation: {
      TASK_WIDGET: 'TASK_WIDGET',
    },
    fs: {
      createFileSystemWatcher: (): unknown => ({
        onDidCreate: vi.fn(),
        onDidDelete: vi.fn(),
        onDidChange: vi.fn(),
      }),
    },
    Uri: {
      file: mocks.uriFileMock,
    },
    env: {
      openExternal: mocks.openExternalMock,
    },
    navigation: {
      navigateToResources: vi.fn(),
      navigateToEditProviderContainerConnection: vi.fn(),
    },
  };
});

let studioApiImpl: StudioApiImpl;
let catalogManager: CatalogManager;
let localRepositoryRegistry: LocalRepositoryRegistry;
let applicationManager: ApplicationManager;

const podmanConnectionMock: PodmanConnection = {
  findRunningContainerProviderConnection: vi.fn(),
} as unknown as PodmanConnection;

beforeEach(async () => {
  vi.resetAllMocks();

  const appUserDirectory = '.';

  // Creating CatalogManager
  catalogManager = new CatalogManager(
    {
      fire: vi.fn().mockResolvedValue(true),
    } as unknown as RpcExtension,
    appUserDirectory,
  );

  applicationManager = {
    removeApplication: mocks.deleteApplicationMock,
    requestPullApplication: vi.fn(),
  } as unknown as ApplicationManager;

  localRepositoryRegistry = new LocalRepositoryRegistry(
    {
      fire: vi.fn().mockResolvedValue(true),
    } as unknown as RpcExtension,
    appUserDirectory,
    {} as unknown as CatalogManager,
  );

  const telemetryMock = {
    logUsage: vi.fn(),
    logError: vi.fn(),
  } as unknown as TelemetryLogger;

  // Creating StudioApiImpl
  studioApiImpl = new StudioApiImpl(
    applicationManager,
    catalogManager,
    {} as ModelsManager,
    telemetryMock,
    localRepositoryRegistry,
    {} as unknown as TaskRegistry,
    {} as unknown as InferenceManager,
    {} as unknown as PlaygroundV2Manager,
    {} as unknown as SnippetManager,
    {} as unknown as CancellationTokenRegistry,
    {} as unknown as ConfigurationRegistry,
    {} as unknown as RecipeManager,
    podmanConnectionMock,
    {} as unknown as NavigationRegistry,
  );

  const listeners: ((value: unknown) => void)[] = [];

  vi.mocked(EventEmitter).mockReturnValue({
    event: vi.fn().mockImplementation(callback => {
      listeners.push(callback);
    }),
    fire: vi.fn().mockImplementation((content: unknown) => {
      listeners.forEach(listener => listener(content));
    }),
  } as unknown as EventEmitter<unknown>);
});

describe.each([true, false])('with model is %o', withModel => {
  test('expect requestPullApplication to provide a tracking id', async () => {
    const connectionMock = {
      name: 'Podman machine',
    } as unknown as ContainerProviderConnection;
    vi.mocked(podmanConnectionMock.findRunningContainerProviderConnection).mockReturnValue(connectionMock);
    vi.spyOn(catalogManager, 'getRecipes').mockReturnValue([
      {
        id: 'recipe 1',
      } as unknown as Recipe,
    ]);
    vi.spyOn(catalogManager, 'getModelById').mockReturnValue({
      id: 'model 1',
    } as unknown as ModelInfo);

    vi.mocked(applicationManager.requestPullApplication).mockResolvedValue('dummy-tracker');

    const recipeId = 'recipe 1';
    let modelId: string | undefined;
    if (withModel) {
      modelId = 'model1';
    }
    const trackingId = await studioApiImpl.requestPullApplication(withModel ? { recipeId, modelId } : { recipeId });
    expect(applicationManager.requestPullApplication).toHaveBeenCalledWith({
      connection: connectionMock,
      recipe: expect.objectContaining({
        id: 'recipe 1',
      }),
      model: withModel
        ? expect.objectContaining({
            id: 'model 1',
          })
        : undefined,
    });
    expect(trackingId).toBe('dummy-tracker');
  });
});

test('requestRemoveApplication should ask confirmation', async () => {
  vi.spyOn(catalogManager, 'getRecipeById').mockReturnValue({
    name: 'Recipe 1',
  } as unknown as Recipe);
  mocks.showWarningMessageMock.mockResolvedValue('Confirm');
  await studioApiImpl.requestRemoveApplication('recipe-id-1', 'model-id-1');
  await timeout(0);
  expect(mocks.deleteApplicationMock).toHaveBeenCalled();
});

test('requestDeleteLocalRepository should ask confirmation', async () => {
  mocks.showWarningMessageMock.mockResolvedValue('Confirm');
  const deleteLocalRepositoryMock = vi.spyOn(localRepositoryRegistry, 'deleteLocalRepository').mockResolvedValue();
  await studioApiImpl.requestDeleteLocalRepository('path');
  await timeout(0);
  expect(deleteLocalRepositoryMock).toHaveBeenCalled();
});

test('if requestDeleteLocalRepository fails an errorMessage should show up', async () => {
  mocks.showWarningMessageMock.mockResolvedValue('Confirm');
  const deleteLocalRepositoryMock = vi
    .spyOn(localRepositoryRegistry, 'deleteLocalRepository')
    .mockRejectedValue('error deleting');
  const errorMessageMock = vi.spyOn(window, 'showErrorMessage').mockResolvedValue('');
  await studioApiImpl.requestDeleteLocalRepository('path');
  await timeout(0);
  expect(deleteLocalRepositoryMock).toHaveBeenCalled();
  expect(errorMessageMock).toBeCalledWith('Error deleting local path "path". Error: error deleting');
});

describe.each([{ os: 'windows' }, { os: 'linux' }, { os: 'macos' }])('verify openVSCode', ({ os }) => {
  test(`check openVSCode generates the correct URL on ${os}`, async () => {
    vi.spyOn(path, 'isAbsolute').mockReturnValue(true);
    vi.spyOn(path, 'normalize').mockImplementation((path: string) => {
      return path;
    });
    const folder = os === 'windows' ? 'C:\\\\Users\\\\podman-desktop\\\\work' : '/home/podman-desktop/work';

    mocks.uriFileMock.mockImplementation((path: string) => {
      return {
        path: path,
        with: (change?: {
          scheme?: string;
          authority?: string;
          path?: string;
          query?: string;
          fragment?: string;
        }): unknown => {
          return {
            path: path,
            ...change,
          };
        },
      };
    });

    mocks.openExternalMock.mockResolvedValue(true);
    await studioApiImpl.openVSCode(folder);
    expect(mocks.openExternalMock).toHaveBeenCalledWith(
      expect.objectContaining({ path: expect.stringMatching(/^\//), authority: 'file', scheme: 'vscode' }),
    );
  });
});

test('openDialog should call podmanDesktopAPi showOpenDialog', async () => {
  const openDialogMock = vi.spyOn(window, 'showOpenDialog');
  await studioApiImpl.openDialog({
    title: 'title',
  });
  expect(openDialogMock).toBeCalledWith({
    title: 'title',
  });
});

test('importModels should call catalogManager', async () => {
  const addLocalModelsMock = vi
    .spyOn(catalogManager, 'importUserModels')
    .mockImplementation((_models: LocalModelImportInfo[]) => Promise.resolve());
  const models: LocalModelImportInfo[] = [
    {
      name: 'name',
      path: 'path',
    },
    {
      name: 'name1',
      path: 'path1',
    },
  ];
  await studioApiImpl.importModels(models);
  expect(addLocalModelsMock).toBeCalledWith(models);
});

describe('validateLocalModel', () => {
  test('Expect validateLocalModel to complete as path is valid', async () => {
    vi.spyOn(path, 'resolve').mockImplementation((path: string) => {
      return path;
    });
    vi.spyOn(path, 'join').mockImplementation((path1: string, path2: string) => `${path1}/${path2}`);
    vi.spyOn(studioApiImpl, 'getModelsInfo').mockResolvedValue([
      {
        id: 'model',
        file: {
          path: 'path1',
          file: 'file.gguf',
        },
      } as unknown as ModelInfo,
    ]);
    await expect(
      studioApiImpl.validateLocalModel({
        path: 'path',
        name: 'file.gguf',
      }),
    ).resolves.not.toThrow();
  });

  test('Expect validateLocalModel to raise an error as path is valid', async () => {
    vi.spyOn(path, 'resolve').mockImplementation((path: string) => {
      return path;
    });
    vi.spyOn(path, 'dirname').mockReturnValue('path');
    vi.spyOn(path, 'basename').mockReturnValue('file.gguf');
    vi.spyOn(path, 'join').mockImplementation((path1: string, path2: string) => `${path1}/${path2}`);
    vi.spyOn(studioApiImpl, 'getModelsInfo').mockResolvedValue([
      {
        id: 'model',
        file: {
          path: 'path',
          file: 'file.gguf',
        },
      } as unknown as ModelInfo,
    ]);
    await expect(
      studioApiImpl.validateLocalModel({
        path: 'path/file.gguf',
        name: 'file',
      }),
    ).rejects.toThrowError('file already imported');
  });
});

test('navigateToResources should call navigation.navigateToResources', async () => {
  const navigationSpy = vi.spyOn(navigation, 'navigateToResources');
  await studioApiImpl.navigateToResources();
  await timeout(0);
  expect(navigationSpy).toHaveBeenCalled();
});

test('navigateToEditConnectionProvider should call navigation.navigateToEditProviderContainerConnection', async () => {
  const connection: ProviderContainerConnection = {
    providerId: 'id',
    connection: {
      endpoint: {
        socketPath: '/path',
      },
      name: 'name',
      type: 'podman',
      status: vi.fn(),
    },
  };
  vi.spyOn(podman, 'getPodmanConnection').mockReturnValue(connection);
  const navigationSpy = vi.spyOn(navigation, 'navigateToEditProviderContainerConnection');
  await studioApiImpl.navigateToEditConnectionProvider('connection');
  await timeout(0);
  expect(navigationSpy).toHaveBeenCalledWith(connection);
});

describe('requestCreateInferenceServer', () => {
  const model = { id: 'model-id' } as unknown as ModelInfo;
  const getModelMetadata = vi.fn();
  const requestCreateInferenceServer = vi.fn();
  let api: StudioApiImpl;

  beforeEach(() => {
    requestCreateInferenceServer.mockResolvedValue('tracking-id');
    api = new StudioApiImpl(
      applicationManager,
      catalogManager,
      { getModelMetadata } as unknown as ModelsManager,
      { logUsage: vi.fn(), logError: vi.fn() } as unknown as TelemetryLogger,
      localRepositoryRegistry,
      {} as unknown as TaskRegistry,
      { requestCreateInferenceServer } as unknown as InferenceManager,
      {} as unknown as PlaygroundV2Manager,
      {} as unknown as SnippetManager,
      {} as unknown as CancellationTokenRegistry,
      {} as unknown as ConfigurationRegistry,
      {} as unknown as RecipeManager,
      podmanConnectionMock,
      {} as unknown as NavigationRegistry,
    );
  });

  test('should not read the model metadata without ctxSize', async () => {
    await api.requestCreateInferenceServer({ modelsInfo: [model], port: 8000 });

    expect(getModelMetadata).not.toHaveBeenCalled();
    expect(requestCreateInferenceServer).toHaveBeenCalled();
  });

  test.each([512, 32768])('should accept ctxSize %d up to the model maximum', async ctxSize => {
    getModelMetadata.mockResolvedValue({ 'general.architecture': 'llama', 'llama.context_length': 32768 });

    await api.requestCreateInferenceServer({ modelsInfo: [model], port: 8000, ctxSize });

    expect(getModelMetadata).toHaveBeenCalledWith('model-id');
    expect(requestCreateInferenceServer).toHaveBeenCalledWith(expect.objectContaining({ ctxSize }));
  });

  test('should reject ctxSize above the model maximum', async () => {
    getModelMetadata.mockResolvedValue({ 'general.architecture': 'llama', 'llama.context_length': 32768 });

    await expect(api.requestCreateInferenceServer({ modelsInfo: [model], port: 8000, ctxSize: 32769 })).rejects.toThrow(
      'ctxSize cannot be greater than the maximum context size of the model (32768).',
    );
    expect(requestCreateInferenceServer).not.toHaveBeenCalled();
  });

  test('should accept ctxSize when the model does not declare a context length', async () => {
    getModelMetadata.mockResolvedValue({ 'general.architecture': 'llama' });

    await api.requestCreateInferenceServer({ modelsInfo: [model], port: 8000, ctxSize: 262144 });

    expect(requestCreateInferenceServer).toHaveBeenCalledWith(expect.objectContaining({ ctxSize: 262144 }));
  });

  test('should accept ctxSize when the model metadata cannot be read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    getModelMetadata.mockRejectedValue(new Error('not a gguf'));

    await api.requestCreateInferenceServer({ modelsInfo: [model], port: 8000, ctxSize: 8192 });

    expect(requestCreateInferenceServer).toHaveBeenCalledWith(expect.objectContaining({ ctxSize: 8192 }));
  });

  test('should reject an invalid ctxSize before reading the metadata', async () => {
    await expect(api.requestCreateInferenceServer({ modelsInfo: [model], port: 8000, ctxSize: 0 })).rejects.toThrow(
      'ctxSize must be an integer greater than or equal to 512.',
    );
    expect(getModelMetadata).not.toHaveBeenCalled();
  });
});
