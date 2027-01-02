<script lang="ts">
import type { ContainerConnectionInfo, ContainerProviderConnectionInfo } from '@shared/models/IContainerConnectionInfo';
import type { ModelCheckerContext, ModelInfo } from '@shared/models/IModelInfo';
import ContainerConnectionStatusInfo from './ContainerConnectionStatusInfo.svelte';
import { studioClient } from '/@/utils/client';
import { configuration } from '/@/stores/extensionConfiguration';
import { fromStore } from 'svelte/store';
import GPUEnabledMachine from '/@/lib/notification/GPUEnabledMachine.svelte';
import { VMType } from '@shared/models/IPodman';

interface Props {
  containerProviderConnection?: ContainerProviderConnectionInfo;
  model?: ModelInfo;
  checkContext?: ModelCheckerContext;
}

let { containerProviderConnection, model, checkContext = 'inference' }: Props = $props();

let connectionInfo: ContainerConnectionInfo | undefined = $state();
let checkRequestId = 0;
let gpuWarningRequired: boolean = $derived(
  !!(
    containerProviderConnection &&
    fromStore(configuration)?.current?.experimentalGPU &&
    shouldRecommendGPU(containerProviderConnection)
  ),
);

function shouldRecommendGPU(connection: ContainerProviderConnectionInfo): boolean {
  return connection.vmType === VMType.APPLEHV || connection.vmType === VMType.APPLEHV_LABEL;
}

async function checkContainerConnectionStatusAndResources(): Promise<void> {
  const requestId = ++checkRequestId;
  try {
    const result = await studioClient.checkContainerConnectionStatusAndResources({
      model: model as ModelInfo & { memory: number },
      context: checkContext,
      connection: containerProviderConnection,
    });
    if (requestId === checkRequestId) {
      connectionInfo = result;
    }
  } catch (err: unknown) {
    console.error(err);
    if (requestId === checkRequestId) {
      connectionInfo = undefined;
    }
  }
}

$effect(() => {
  if (typeof model?.memory === 'number' && containerProviderConnection) {
    checkContainerConnectionStatusAndResources().catch(console.error);
  } else {
    checkRequestId++;
    connectionInfo = undefined;
  }
});
</script>

{#if gpuWarningRequired}
  <GPUEnabledMachine />
{/if}
{#if connectionInfo}
  <ContainerConnectionStatusInfo connectionInfo={connectionInfo} />
{/if}
