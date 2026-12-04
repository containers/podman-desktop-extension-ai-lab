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
import type { InferenceServer, InferenceServerStatus, InferenceType } from '@shared/models/IInference';
import type { PodmanConnection, PodmanConnectionEvent } from '../podmanConnection';
import { containerEngine, Disposable } from '@podman-desktop/api';
import type { ContainerInfo, TelemetryLogger, ContainerProviderConnection } from '@podman-desktop/api';
import type { ContainerRegistry, ContainerEvent } from '../../registries/ContainerRegistry';
import {
  getInferenceType,
  getInferenceTypes,
  isTransitioning,
  LABEL_INFERENCE_SERVER,
  LABEL_INFERENCE_TYPE,
  parseInferenceType,
} from '../../utils/inferenceUtils';
import { Publisher } from '../../utils/Publisher';
import { MSG_INFERENCE_SERVERS_UPDATE } from '@shared/Messages';
import type { InferenceServerConfig } from '@shared/models/InferenceServerConfig';
import type { ModelsManager } from '../modelsManager';
import type { TaskRegistry } from '../../registries/TaskRegistry';
import { getRandomString } from '../../utils/randomUtils';
import { basename, dirname } from 'node:path';
import type { InferenceProviderRegistry } from '../../registries/InferenceProviderRegistry';
import type { InferenceProvider } from '../../workers/provider/InferenceProvider';
import type { ModelInfo } from '@shared/models/IModelInfo';
import type { CatalogManager } from '../catalogManager';
import { getHash } from '../../utils/sha';
import type { RpcExtension } from '@shared/messages/MessageProxy';
import { TaskRunner } from '../TaskRunner';

export class InferenceManager extends Publisher<InferenceServer[]> implements Disposable {
  // Inference server map (containerId -> InferenceServer)
  #servers: Map<string, InferenceServer>;
  // Is initialized
  #initialized: boolean;
  // In-flight initial load, awaited by whenInitialized (see whenInitialized)
  #initialization: Promise<void> | undefined;
  // Disposables
  #disposables: Disposable[];
  #taskRunner: TaskRunner;

  constructor(
    rpcExtension: RpcExtension,
    private containerRegistry: ContainerRegistry,
    private podmanConnection: PodmanConnection,
    private modelsManager: ModelsManager,
    private telemetry: TelemetryLogger,
    private taskRegistry: TaskRegistry,
    private inferenceProviderRegistry: InferenceProviderRegistry,
    private catalogManager: CatalogManager,
  ) {
    super(rpcExtension, MSG_INFERENCE_SERVERS_UPDATE, () => this.getServers());
    this.#servers = new Map<string, InferenceServer>();
    this.#disposables = [];
    this.#initialized = false;
    this.#taskRunner = new TaskRunner(this.taskRegistry);
  }

  init(): void {
    this.podmanConnection.onPodmanConnectionEvent(this.watchMachineEvent.bind(this));
    this.containerRegistry.onStartContainerEvent(this.watchContainerStart.bind(this));
    this.catalogManager.onUpdate(() => {
      this.retryableRefresh(1).catch(() => {});
    });
    // Kick off the initial load; creation flows await the same attempt via whenInitialized.
    this.whenInitialized().catch((err: unknown) => {
      console.error('Inference manager failed to initialize.', err);
    });
  }

  public isInitialize(): boolean {
    return this.#initialized;
  }

  /**
   * Resolve once the manager has completed its initial load.
   *
   * The initial load runs asynchronously (it lists containers, which can be slow on some container
   * providers), so creation flows await this instead of failing immediately when a user triggers an
   * action shortly after the extension starts. It waits exactly as long as the load actually takes
   * rather than a fixed timeout. Bounded: {@link retryableRefresh} rejects once its retry budget is
   * spent, and a later caller re-arms a fresh attempt, so callers never await a promise nothing will
   * settle.
   */
  protected whenInitialized(): Promise<void> {
    if (this.#initialized) return Promise.resolve();
    this.#initialization ??= this.retryableRefresh(3, true).finally(() => {
      this.#initialization = undefined;
    });
    return this.#initialization;
  }

  /**
   * Cleanup the manager
   */
  dispose(): void {
    this.cleanDisposables();
    this.#servers.clear();
    this.#initialized = false;
    this.#initialization = undefined;
  }

  /**
   * Clean class disposables
   */
  private cleanDisposables(): void {
    this.#disposables.forEach(disposable => disposable.dispose());
  }

  /**
   * Get the Inference servers
   */
  public getServers(): InferenceServer[] {
    return Array.from(this.#servers.values());
  }

  /**
   * Get the Unique registered Inference provider types
   */

  public getRegisteredProviders(): InferenceType[] {
    const types: InferenceType[] = this.inferenceProviderRegistry.getAll().map(provider => provider.type);
    return [...new Set(types)];
  }

  /**
   * return an inference server
   * @param containerId the containerId of the inference server
   */
  public get(containerId: string): InferenceServer | undefined {
    return this.#servers.get(containerId);
  }

  /**
   * return the enabled inference providers supporting the given backend
   */
  private getEnabledProviders(backend: InferenceType): InferenceProvider[] {
    return this.inferenceProviderRegistry.getByType(backend).filter(provider => provider.enabled());
  }

  /**
   * Return the backend to use to run the given models: the first backend supported by all the models,
   * in their order of preference, having an enabled inference provider.
   * @param modelsInfo the models to run
   * @param allowed if defined, restrict the backends to choose from
   * @return the backend to use, or undefined if no enabled provider supports the models
   */
  public getPreferredBackend(modelsInfo: ModelInfo[], allowed?: string[]): InferenceType | undefined {
    return getInferenceTypes(modelsInfo)
      .filter(backend => !allowed || allowed.includes(backend))
      .find(backend => this.getEnabledProviders(backend).length > 0);
  }

  /**
   * return the inference server which is using the specific model, a model is served by a single inference server
   * it throws if none of the model backends is currently supported
   * @param model the model used by the inference server
   * @param allowed if defined, restrict the backends considered when checking the support
   */
  public findServerByModel(model: ModelInfo, allowed?: string[]): InferenceServer | undefined {
    // check if a model backend is supported
    if (!this.getPreferredBackend([model], allowed)) {
      throw new Error('no enabled provider could be found.');
    }
    return this.getServers().find(s => s.models.some(m => m.id === model.id));
  }

  /**
   * Creating an inference server can be heavy task (pulling image, uploading model to WSL etc.)
   * The frontend cannot wait endlessly, therefore we provide a method returning a tracking identifier
   * that can be used to fetch the tasks
   *
   * @param config the config to use to create the inference server
   *
   * @return a unique tracking identifier to follow the creation request
   */
  requestCreateInferenceServer(config: InferenceServerConfig): string {
    // create a tracking id to put in the labels
    const trackingId: string = getRandomString();

    config.labels = {
      ...config.labels,
      trackingId: trackingId,
    };

    this.#taskRunner
      .runAsTask(
        {
          trackingId: trackingId,
        },
        {
          loadingLabel: 'Creating Inference server',
          errorMsg: err => `Something went wrong while trying to create an inference server ${String(err)}.`,
          failFastSubtasks: true,
        },
        async ({ updateLabels }) => {
          const containerId = await this.createInferenceServer(config);
          updateLabels(labels => ({ ...labels, containerId }));
        },
      )
      .catch(() => {});

    return trackingId;
  }

  /**
   * Given an engineId, it will create an inference server using an InferenceProvider.
   * @param config
   *
   * @return the containerId of the created inference server
   */
  async createInferenceServer(config: InferenceServerConfig): Promise<string> {
    // Wait for the manager's async initialization instead of failing immediately: a user can
    // request a playground/inference server before the initial container listing has completed,
    // which is especially likely on slow container providers.
    await this.whenInitialized();

    // a model may support several backends {@link InferenceType}: use the requested one, or the preferred one
    if (config.backend && !getInferenceTypes(config.modelsInfo).includes(config.backend)) {
      throw new Error(`backend ${config.backend} is not supported by the models.`);
    }

    let provider: InferenceProvider;
    if (config.inferenceProvider) {
      provider = this.inferenceProviderRegistry.get(config.inferenceProvider);
      if (!provider.enabled()) throw new Error('provider requested is not enabled.');
      if (config.backend && provider.type !== config.backend) {
        throw new Error(`provider ${config.inferenceProvider} does not support the backend ${config.backend}.`);
      }
    } else {
      const backend = config.backend ?? this.getPreferredBackend(config.modelsInfo);
      const providers: InferenceProvider[] = backend ? this.getEnabledProviders(backend) : [];
      if (providers.length === 0) throw new Error('no enabled provider could be found.');
      provider = providers[0];
    }

    // keep track of the backend used, as a model may support several backends
    config.labels = {
      ...config.labels,
      [LABEL_INFERENCE_TYPE]: provider.type,
    };

    let connection: ContainerProviderConnection | undefined = undefined;
    if (config.connection) {
      connection = this.podmanConnection.getContainerProviderConnection(config.connection);
    } else {
      connection = this.podmanConnection.findRunningContainerProviderConnection();
    }

    if (!connection) throw new Error('cannot find running container provider connection');

    await provider.prePerform(config);

    // upload models to podman machine if user system is supported
    config.modelsInfo = await Promise.all(
      config.modelsInfo.map(modelInfo =>
        this.modelsManager.uploadModelToPodmanMachine(connection, modelInfo, config.labels).then(path => ({
          ...modelInfo,
          file: {
            path: dirname(path),
            file: basename(path),
          },
        })),
      ),
    );

    // create the inference server using the selected inference provider
    const inferenceServer = await provider.perform(config);

    // Adding a new inference server
    this.#servers.set(inferenceServer.container.containerId, inferenceServer);

    // Watch for container changes
    this.watchContainerStatus(inferenceServer.container.engineId, inferenceServer.container.containerId);

    // Log usage
    this.telemetry.logUsage('inference.start', {
      models: config.modelsInfo.map(model => getHash(model.id)),
    });

    this.notify();
    return inferenceServer.container.containerId;
  }

  /**
   * Given an engineId and a containerId, inspect the container and update the servers
   * @param engineId
   * @param containerId
   * @private
   */
  private updateServerStatus(engineId: string, containerId: string): void {
    const server = this.#servers.get(containerId);
    if (server === undefined)
      throw new Error('Something went wrong while trying to get container status got undefined Inference Server.');

    // we should not update the server while we are in a transition state.
    if (isTransitioning(server)) return;

    // Inspect container
    containerEngine
      .inspectContainer(engineId, containerId)
      .then(result => {
        // Update server
        this.#servers.set(containerId, {
          ...server,
          status: result.State.Status === 'running' ? 'running' : 'stopped',
          health: result.State.Health,
        });
        this.notify();
      })
      .catch((err: unknown) => {
        console.error(
          `Something went wrong while trying to inspect container ${containerId}. Trying to refresh servers.`,
          err,
        );
        this.retryableRefresh(2).catch(() => {});
      });
  }

  /**
   * Watch for container status changes
   * @param engineId
   * @param containerId the container to watch out
   */
  private watchContainerStatus(engineId: string, containerId: string): void {
    // Update now
    this.updateServerStatus(engineId, containerId);

    // Create a pulling update for container health check
    const intervalId = setInterval(this.updateServerStatus.bind(this, engineId, containerId), 10000);

    this.#disposables.push(
      Disposable.create(() => {
        clearInterval(intervalId);
      }),
    );
    // Subscribe to container status update
    const disposable = this.containerRegistry.subscribe(containerId, (status: string) => {
      switch (status) {
        case 'die':
          this.updateServerStatus(engineId, containerId);
          clearInterval(intervalId);
          break;
        case 'remove':
          // Update the list of servers
          this.removeInferenceServer(containerId);
          disposable.dispose();
          clearInterval(intervalId);
          break;
      }
    });
    // Allowing cleanup if extension is stopped
    this.#disposables.push(disposable);
  }

  private watchMachineEvent(_event: PodmanConnectionEvent): void {
    this.retryableRefresh(2).catch(() => {});
  }

  /**
   * Listener for container start events
   * @param event the event containing the id of the container
   */
  private watchContainerStart(event: ContainerEvent): void {
    // We might have a start event for an inference server we already know about
    if (this.#servers.has(event.id)) return;

    containerEngine
      .listContainers()
      .then(containers => {
        const container = containers.find(c => c.Id === event.id);
        if (container === undefined) {
          return;
        }
        if (container.Labels && LABEL_INFERENCE_SERVER in container.Labels) {
          this.watchContainerStatus(container.engineId, container.Id);
        }
      })
      .catch((err: unknown) => {
        console.error(`Something went wrong in container start listener.`, err);
      });
  }

  /**
   * Refresh the inference servers, retrying with backoff on failure.
   *
   * Returns a promise so the initial load can be awaited (see {@link whenInitialized}); event-driven
   * callers invoke it fire-and-forget. On exhausting the retry budget it cleans the manager and
   * rejects.
   *
   * @param retry the number of attempts allowed
   * @param untilInitialized when true, stop early if a concurrent refresh already initialized the
   *   manager. Used by the initial load so a transient failure cannot reject callers the manager has,
   *   in fact, finished initializing for. Event-driven refreshes leave this false: they must always
   *   run to pick up changes, even once initialized.
   */
  private async retryableRefresh(retry: number = 3, untilInitialized = false): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      if (untilInitialized && this.#initialized) return;
      try {
        await this.refreshInferenceServers();
        return;
      } catch (err: unknown) {
        if (untilInitialized && this.#initialized) return;
        if (attempt >= retry) {
          console.error('Cannot refresh inference servers: retry limit has been reached. Cleaning manager.');
          this.cleanDisposables();
          this.#servers.clear();
          this.#initialized = false;
          throw new Error('Inference manager failed to initialize.', { cause: err });
        }
        console.warn(
          `Something went wrong while trying to refresh inference server. (attempt ${attempt}/${retry})`,
          err,
        );
        // eslint-disable-next-line sonarjs/pseudo-random
        await new Promise(resolve => setTimeout(resolve, 2000 + Math.random() * 1000));
      }
    }
  }

  /**
   * Refresh the inference servers by listing all containers.
   *
   * This method has an important impact as it (re-)create all inference servers
   */
  private async refreshInferenceServers(): Promise<void> {
    const containers: ContainerInfo[] = await containerEngine.listContainers();
    const filtered = containers.filter(c => c.Labels && LABEL_INFERENCE_SERVER in c.Labels);

    // clean existing disposables
    this.cleanDisposables();
    this.#servers = new Map<string, InferenceServer>(
      filtered.map(containerInfo => {
        let modelInfos: ModelInfo[] = [];
        try {
          const modelIds: string[] = JSON.parse(containerInfo.Labels[LABEL_INFERENCE_SERVER]);
          modelInfos = modelIds
            .filter(id => this.modelsManager.isModelOnDisk(id))
            .map(id => this.modelsManager.getModelInfo(id));
        } catch (err: unknown) {
          console.error('Something went wrong while getting the models ids from the label.', err);
        }

        return [
          containerInfo.Id,
          {
            container: {
              containerId: containerInfo.Id,
              engineId: containerInfo.engineId,
            },
            connection: {
              port: !!containerInfo.Ports && containerInfo.Ports.length > 0 ? containerInfo.Ports[0].PublicPort : -1,
            },
            status: containerInfo.Status === 'running' ? 'running' : 'stopped',
            models: modelInfos,
            type: containerInfo.Labels[LABEL_INFERENCE_TYPE]
              ? parseInferenceType(containerInfo.Labels[LABEL_INFERENCE_TYPE])
              : getInferenceType(modelInfos),
            labels: containerInfo.Labels || {},
          },
        ];
      }),
    );

    // (re-)create container watchers
    this.#servers.forEach(server => this.watchContainerStatus(server.container.engineId, server.container.containerId));
    this.#initialized = true;
    // notify update
    this.notify();
  }

  /**
   * Remove the reference of the inference server
   * /!\ Does not delete the corresponding container
   * @param containerId
   */
  private removeInferenceServer(containerId: string): void {
    this.#servers.delete(containerId);
    this.notify();
  }

  /**
   * Delete the InferenceServer instance from #servers and matching container
   * @param containerId the id of the container running the Inference Server
   */
  async deleteInferenceServer(containerId: string): Promise<void> {
    const server = this.#servers.get(containerId);
    if (!server) {
      throw new Error(`cannot find a corresponding server for container id ${containerId}.`);
    }

    try {
      // Set status a deleting
      this.setInferenceServerStatus(server.container.containerId, 'deleting');

      // If the server is running we need to stop it.
      if (server.status === 'running') {
        await containerEngine.stopContainer(server.container.engineId, server.container.containerId);
      }

      // Delete the container
      await containerEngine.deleteContainer(server.container.engineId, server.container.containerId);

      // Delete the reference
      this.removeInferenceServer(containerId);
    } catch (err: unknown) {
      console.error('Something went wrong while trying to delete the inference server.', err);
      this.setInferenceServerStatus(server.container.containerId, 'error');
      this.retryableRefresh(2).catch(() => {});
    }
  }

  /**
   * Start an inference server from the container id
   * @param containerId the identifier of the container to start
   */
  async startInferenceServer(containerId: string): Promise<void> {
    // Wait for the initial load instead of failing fast: the server map is only populated once it
    // completes, so an early action would otherwise spuriously report the server as missing.
    await this.whenInitialized();

    const server = this.#servers.get(containerId);
    if (server === undefined) throw new Error(`cannot find a corresponding server for container id ${containerId}.`);

    try {
      // set status to starting
      this.setInferenceServerStatus(server.container.containerId, 'starting');
      await containerEngine.startContainer(server.container.engineId, server.container.containerId);

      this.setInferenceServerStatus(server.container.containerId, 'running');
      // start watch for container status update
      this.watchContainerStatus(server.container.engineId, server.container.containerId);
    } catch (error: unknown) {
      console.error(error);
      this.telemetry.logError('inference.start', {
        message: 'error starting inference',
        error: error,
      });
      this.setInferenceServerStatus(server.container.containerId, 'error');
      this.retryableRefresh(1).catch(() => {});
    }
  }

  /**
   * Stop an inference server from the container id
   * @param containerId the identifier of the container to stop
   */
  async stopInferenceServer(containerId: string): Promise<void> {
    await this.whenInitialized();

    const server = this.#servers.get(containerId);
    if (server === undefined) throw new Error(`cannot find a corresponding server for container id ${containerId}.`);

    if (isTransitioning(server)) throw new Error(`cannot stop a transitioning server.`);

    try {
      // set server to stopping
      this.setInferenceServerStatus(server.container.containerId, 'stopping');

      await containerEngine.stopContainer(server.container.engineId, server.container.containerId);
      // once stopped update the status
      this.setInferenceServerStatus(server.container.containerId, 'stopped');
    } catch (error: unknown) {
      console.error(error);
      this.telemetry.logError('inference.stop', {
        message: 'error stopping inference',
        error: error,
      });

      this.setInferenceServerStatus(server.container.containerId, 'error');
      this.retryableRefresh(1).catch(() => {});
    }
  }

  /**
   * Given an containerId, set the status of the corresponding inference server
   * @param containerId
   * @param status
   */
  private setInferenceServerStatus(containerId: string, status: InferenceServerStatus): void {
    const server = this.#servers.get(containerId);
    if (server === undefined) throw new Error(`cannot find a corresponding server for container id ${containerId}.`);

    this.#servers.set(server.container.containerId, {
      ...server,
      status: status,
      health: undefined, // always reset health history when changing status
    });
    this.notify();
  }
}
