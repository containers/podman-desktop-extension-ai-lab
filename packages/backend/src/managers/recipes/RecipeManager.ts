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
import type { GitCloneInfo, GitManager } from '../gitManager';
import type { TaskRegistry } from '../../registries/TaskRegistry';
import type { Recipe, RecipeComponents } from '@shared/models/IRecipe';
import path from 'node:path';
import type { Task } from '@shared/models/ITask';
import type { LocalRepositoryRegistry } from '../../registries/LocalRepositoryRegistry';
import type { AIConfig, AIConfigFile, ContainerConfig } from '../../models/AIConfig';
import { parseYamlFile } from '../../models/AIConfig';
import { existsSync, statSync } from 'node:fs';
import { goarch } from '../../utils/arch';
import type { BuilderManager } from './BuilderManager';
import type { Disposable } from '@podman-desktop/api';
import { CONFIG_FILENAME } from '../../utils/RecipeConstants';
import type { InferenceManager } from '../inference/inferenceManager';
import { getModelInferenceTypes, withDefaultConfiguration } from '../../utils/inferenceUtils';
import type { InferenceServer } from '@shared/models/IInference';
import { type ApplicationOptions, isApplicationOptionsWithModelInference } from '../../models/ApplicationOptions';

export interface AIContainers {
  aiConfigFile: AIConfigFile;
  containers: ContainerConfig[];
}

export class RecipeManager implements Disposable {
  constructor(
    private appUserDirectory: string,
    private git: GitManager,
    private taskRegistry: TaskRegistry,
    private builderManager: BuilderManager,
    private localRepositories: LocalRepositoryRegistry,
    private inferenceManager: InferenceManager,
  ) {}

  dispose(): void {}

  init(): void {}

  private async doCheckout(gitCloneInfo: GitCloneInfo, labels?: { [id: string]: string }): Promise<void> {
    // Creating checkout task
    const checkoutTask: Task = this.taskRegistry.createTask('Checking out repository', 'loading', {
      ...labels,
      git: 'checkout',
    });

    try {
      await this.git.processCheckout(gitCloneInfo);
      checkoutTask.state = 'success';
    } catch (err: unknown) {
      checkoutTask.state = 'error';
      checkoutTask.error = String(err);
      // propagate error
      throw err;
    } finally {
      // Update task registry
      this.taskRegistry.updateTask(checkoutTask);
    }
  }

  public async cloneRecipe(recipe: Recipe, labels?: { [key: string]: string }): Promise<void> {
    const localFolder = path.join(this.appUserDirectory, recipe.id);

    // clone the recipe repository on the local folder
    const gitCloneInfo: GitCloneInfo = {
      repository: recipe.repository,
      ref: recipe.ref,
      targetDirectory: localFolder,
    };
    await this.doCheckout(gitCloneInfo, {
      ...labels,
      'recipe-id': recipe.id,
    });

    this.localRepositories.register({
      path: gitCloneInfo.targetDirectory,
      sourcePath: path.join(gitCloneInfo.targetDirectory, recipe.basedir ?? ''),
      labels: {
        'recipe-id': recipe.id,
      },
    });
  }

  public async buildRecipe(options: ApplicationOptions, labels?: { [key: string]: string }): Promise<RecipeComponents> {
    const localFolder = path.join(this.appUserDirectory, options.recipe.id);

    let inferenceServer: InferenceServer | undefined;
    if (isApplicationOptionsWithModelInference(options)) {
      // if the recipe and the model have a backend in common, we give priority to using an inference server
      const backends = getModelInferenceTypes(options.model).filter(backend =>
        options.recipe.backends?.includes(backend),
      );
      if (backends.length > 0) {
        let task: Task | undefined;
        try {
          inferenceServer = this.inferenceManager.findServerByModel(options.model, backends);
          task = this.taskRegistry.createTask('Starting Inference server', 'loading', labels);
          // a model is served by a single inference server: it cannot be used if the recipe does not support its backend.
          // This check must be done once the task is created, otherwise the error would be ignored below
          if (inferenceServer && !backends.includes(inferenceServer.type)) {
            throw new Error(
              `the model ${options.model.name} is already served by an inference server running ${inferenceServer.type}, which is not supported by the recipe. Delete this inference server to start the recipe.`,
            );
          }
          if (!inferenceServer) {
            const inferenceContainerId = await this.inferenceManager.createInferenceServer(
              await withDefaultConfiguration({
                modelsInfo: [options.model],
                // use the backend selected by the user if supported by the recipe
                backend:
                  options.backend && backends.includes(options.backend)
                    ? options.backend
                    : this.inferenceManager.getPreferredBackend([options.model], backends),
              }),
            );
            inferenceServer = this.inferenceManager.get(inferenceContainerId);
            this.taskRegistry.updateTask({
              ...task,
              labels: {
                ...task.labels,
                containerId: inferenceContainerId,
              },
            });
          } else if (inferenceServer.status === 'stopped') {
            await this.inferenceManager.startInferenceServer(inferenceServer.container.containerId);
          }
          task.state = 'success';
        } catch (e) {
          // we only skip the task update if the error is that we do not support this backend.
          // If so, we build the image for the model service
          if (task && String(e) !== 'no enabled provider could be found.') {
            task.state = 'error';
            task.error = `Something went wrong while starting the inference server: ${String(e)}`;
            throw e;
          }
        } finally {
          if (task) {
            this.taskRegistry.updateTask(task);
          }
        }
      }
    }

    // load and parse the recipe configuration file and filter containers based on architecture
    const configAndFilteredContainers = this.getConfigAndFilterContainers(
      options.recipe.basedir,
      localFolder,
      !!inferenceServer,
      {
        ...labels,
        'recipe-id': options.recipe.id,
      },
    );

    const images = await this.builderManager.build(
      options.connection,
      options.recipe,
      configAndFilteredContainers.containers,
      configAndFilteredContainers.aiConfigFile.path,
      {
        ...labels,
        'recipe-id': options.recipe.id,
      },
    );

    return {
      images,
      inferenceServer,
    };
  }

  private getConfigAndFilterContainers(
    recipeBaseDir: string | undefined,
    localFolder: string,
    useInferenceServer: boolean,
    labels?: { [key: string]: string },
  ): AIContainers {
    // Adding loading configuration task
    const task = this.taskRegistry.createTask('Loading configuration', 'loading', labels);

    let aiConfigFile: AIConfigFile;
    try {
      // load and parse the recipe configuration file
      aiConfigFile = this.getConfiguration(recipeBaseDir, localFolder);
    } catch (e) {
      task.error = `Something went wrong while loading configuration: ${String(e)}.`;
      this.taskRegistry.updateTask(task);
      throw e;
    }

    // filter the containers based on architecture, gpu accelerator and backend (that define which model supports)
    let filteredContainers: ContainerConfig[] = this.filterContainers(aiConfigFile.aiConfig);
    // if we are using the inference server we can remove the model service
    if (useInferenceServer) {
      filteredContainers = filteredContainers.filter(c => !c.modelService);
    }
    if (filteredContainers.length > 0) {
      // Mark as success.
      task.state = 'success';
      this.taskRegistry.updateTask(task);
    } else {
      // Mark as failure.
      task.error = 'No containers available.';
      this.taskRegistry.updateTask(task);
      throw new Error('No containers available.');
    }

    return {
      aiConfigFile: aiConfigFile,
      containers: filteredContainers,
    };
  }

  private filterContainers(aiConfig: AIConfig): ContainerConfig[] {
    return aiConfig.application.containers.filter(
      container => container.gpu_env.length === 0 && container.arch.some(arc => arc === goarch()),
    );
  }

  private getConfiguration(recipeBaseDir: string | undefined, localFolder: string): AIConfigFile {
    let configFile: string;
    if (recipeBaseDir !== undefined) {
      configFile = path.join(localFolder, recipeBaseDir, CONFIG_FILENAME);
    } else {
      configFile = path.join(localFolder, CONFIG_FILENAME);
    }

    if (!existsSync(configFile)) {
      throw new Error(`The file located at ${configFile} does not exist.`);
    }

    // If the user configured the config as a directory we check for "ai-lab.yaml" inside.
    if (statSync(configFile).isDirectory()) {
      const tmpPath = path.join(configFile, CONFIG_FILENAME);
      // If it has the ai-lab.yaml we use it.
      if (existsSync(tmpPath)) {
        configFile = tmpPath;
      }
    }

    // Parsing the configuration
    console.log(`Reading configuration from ${configFile}.`);
    let aiConfig: AIConfig;
    try {
      aiConfig = parseYamlFile(configFile, goarch());
    } catch (err) {
      console.error('Cannot load configure file.', err);
      throw new Error(`Cannot load configuration file.`, { cause: err });
    }

    // Mark as success.
    return {
      aiConfig,
      path: configFile,
    };
  }
}
