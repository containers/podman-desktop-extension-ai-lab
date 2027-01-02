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
import { beforeEach, expect, test, vi } from 'vitest';

import { tick } from 'svelte';
import { render, screen } from '@testing-library/svelte';
import { studioClient } from '../../utils/client';
import ContainerConnectionWrapper from '/@/lib/notification/ContainerConnectionWrapper.svelte';
import type { ModelInfo } from '@shared/models/IModelInfo';
import type { ContainerConnectionInfo, ContainerProviderConnectionInfo } from '@shared/models/IContainerConnectionInfo';
import { VMType } from '@shared/models/IPodman';

vi.mock('../../utils/client', async () => ({
  studioClient: {
    checkContainerConnectionStatusAndResources: vi.fn(),
    getExtensionConfiguration: vi.fn(),
  },
  rpcBrowser: {
    subscribe: (): unknown => {
      return {
        unsubscribe: (): void => {},
      };
    },
  },
}));

const modelMock: ModelInfo = {
  name: 'Dummy',
  description: '',
  properties: {},
  id: 'dummy-model-id',
};

const connection: ContainerProviderConnectionInfo = {
  status: 'started',
  name: 'Podman machine',
  type: 'podman',
  providerId: 'podman',
  vmType: VMType.QEMU,
};

beforeEach(() => {
  vi.resetAllMocks();

  vi.mocked(studioClient.checkContainerConnectionStatusAndResources).mockResolvedValue({
    name: 'Podman',
    canRedirect: false,
    status: 'running',
  });
  vi.mocked(studioClient.getExtensionConfiguration).mockResolvedValue({
    experimentalGPU: false,
    apiPort: 0,
    modelsPath: '',
    inferenceRuntime: 'llama-cpp',
    modelUploadDisabled: false,
    showGPUPromotion: false,
    appearance: 'dark',
  });
});

test('model without memory should not check for status', async () => {
  render(ContainerConnectionWrapper, {
    model: modelMock,
    containerProviderConnection: connection,
  });
  expect(studioClient.checkContainerConnectionStatusAndResources).not.toHaveBeenCalled();
});

test('model with memory should check for status', async () => {
  const memoryModel = { ...modelMock, memory: 1024 };
  render(ContainerConnectionWrapper, {
    model: memoryModel,
    containerProviderConnection: connection,
  });
  expect(studioClient.checkContainerConnectionStatusAndResources).toHaveBeenCalledWith({
    connection: connection,
    model: memoryModel,
    context: 'inference',
  });
});

test('context should be propagated', async () => {
  const memoryModel = { ...modelMock, memory: 1024 };
  render(ContainerConnectionWrapper, {
    model: memoryModel,
    containerProviderConnection: connection,
    checkContext: 'recipe',
  });
  expect(studioClient.checkContainerConnectionStatusAndResources).toHaveBeenCalledWith({
    connection: connection,
    model: memoryModel,
    context: 'recipe',
  });
});

test.each(['inference', 'recipe'] as const)(
  'clears warning banner when switching from low-resources QEMU connection to native connection in %s workflow',
  async checkContext => {
    const memoryModel = { ...modelMock, memory: 1024 };
    const nativeConnection: ContainerProviderConnectionInfo = {
      status: 'started',
      name: 'podman-native',
      type: 'podman',
      providerId: 'podman',
      vmType: VMType.UNKNOWN,
    };

    vi.mocked(studioClient.checkContainerConnectionStatusAndResources)
      .mockResolvedValueOnce({
        name: 'Podman machine',
        canEdit: true,
        canRedirect: true,
        cpus: 2,
        cpusExpected: 4,
        memoryExpected: 4096,
        memoryIdle: 2048,
        status: 'low-resources',
      })
      .mockResolvedValueOnce({
        status: 'native',
        canRedirect: true,
      });

    const { rerender } = render(ContainerConnectionWrapper, {
      model: memoryModel,
      containerProviderConnection: connection,
      checkContext,
    });

    await vi.waitFor(() => {
      expect(screen.getByLabelText('Container connection info banner')).toBeInTheDocument();
    });

    await rerender({
      model: memoryModel,
      containerProviderConnection: nativeConnection,
      checkContext,
    });

    await vi.waitFor(() => {
      expect(screen.queryByLabelText('Container connection info banner')).not.toBeInTheDocument();
    });
  },
);

test('ignores stale low-resources response when switching to native before it resolves', async () => {
  let resolveSlowCheck: ((value: ContainerConnectionInfo) => void) | undefined;
  let callCount = 0;

  vi.mocked(studioClient.checkContainerConnectionStatusAndResources).mockImplementation(async () => {
    callCount += 1;
    if (callCount === 1) {
      return await new Promise<ContainerConnectionInfo>(resolve => {
        resolveSlowCheck = resolve;
      });
    }
    return { status: 'native', canRedirect: true };
  });

  const qemuConnection: ContainerProviderConnectionInfo = {
    name: 'podman-machine-default',
    providerId: 'podman',
    status: 'started',
    type: 'podman',
    vmType: VMType.QEMU,
  };
  const nativeConnection: ContainerProviderConnectionInfo = {
    name: 'podman-native',
    providerId: 'podman',
    status: 'started',
    type: 'podman',
    vmType: VMType.UNKNOWN,
  };

  const { rerender } = render(ContainerConnectionWrapper, {
    model: { memory: 1024 } as ModelInfo,
    containerProviderConnection: qemuConnection,
    checkContext: 'inference',
  });

  await rerender({
    model: { memory: 1024 } as ModelInfo,
    containerProviderConnection: nativeConnection,
    checkContext: 'inference',
  });

  resolveSlowCheck?.({
    name: 'Podman machine',
    cpus: 2,
    memoryIdle: 2048,
    cpusExpected: 4,
    memoryExpected: 4096,
    status: 'low-resources',
    canEdit: true,
    canRedirect: false,
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  await tick();

  expect(screen.queryByLabelText('Container connection info banner')).not.toBeInTheDocument();
});
