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

import type { Disposable } from '@podman-desktop/api';
import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import type { Server } from 'node:http';
import path, { resolve } from 'node:path';
import http from 'node:http';
import { existsSync } from 'node:fs';
import * as podmanDesktopApi from '@podman-desktop/api';
import { readFile } from 'node:fs/promises';
import type { ModelsManager } from './modelsManager';
import type { components } from '../../src-generated/openapi';
import type { ModelInfo } from '@shared/models/IModelInfo';
import type { ConfigurationRegistry } from '../registries/ConfigurationRegistry';
import { getFreeRandomPort } from '../utils/ports';
import * as OpenApiValidator from 'express-openapi-validator';
import type { HttpError, OpenApiRequest } from 'express-openapi-validator/dist/framework/types';
import type { CatalogManager } from './catalogManager';
import { isProgressEvent } from '../models/baseEvent';
import type { InferenceManager } from './inference/inferenceManager';
import { withDefaultConfiguration } from '../utils/inferenceUtils';
import type { InferenceServer } from '@shared/models/IInference';
import OpenAI from 'openai';
import type { ChatCompletionMessageParam } from 'openai/resources';
import type { ContainerRegistry } from '../registries/ContainerRegistry';
import type { Stream } from 'openai/streaming';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import swaggerUi from 'swagger-ui-express';
import { getAbsoluteFSPath } from 'swagger-ui-dist';
import openAiApi from '../assets/openai.json';

const SHOW_API_ERROR_COMMAND = 'ai-lab.show-api-error';

export const PREFERENCE_RANDOM_PORT = 0;

type ListModelResponse = components['schemas']['ListModelResponse'];
type Message = components['schemas']['Message'];
type ProcessModelResponse = components['schemas']['ProcessModelResponse'];

type OpenAIErrorType = 'invalid_request_error' | 'server_error';

interface OpenAIModel {
  id: string;
  object: 'model';
  created: number;
  owned_by: string;
}

// error shape set by body-parser (express.json)
interface BodyParserError {
  status?: number;
  type?: string;
  message?: string;
}

interface SwaggerRequest extends Request {
  swaggerDoc?: { servers: { description: string; url: string }[] };
}

function asListModelResponse(model: ModelInfo): ListModelResponse {
  return {
    model: model.name,
    name: model.name,
    digest: toDigest(model.name, model.sha256),
    size: model.file?.size,
    modified_at: model.file?.creation?.toISOString(),
    details: {},
  };
}

function asOpenAIModel(model: ModelInfo): OpenAIModel {
  const creation = model.file?.creation;
  return {
    id: model.name,
    object: 'model',
    created: creation ? Math.floor(new Date(creation).getTime() / 1000) : 0,
    owned_by: 'Podman AI Lab',
  };
}

// ollama expect at least 12 characters for the digest
function toDigest(name: string, sha256?: string): string {
  return sha256 ?? crypto.createHash('sha256').update(name).digest('hex');
}

function asProcessModelResponse(model: ModelInfo): ProcessModelResponse {
  return {
    name: model.name,
    model: model.name,
    size: model.memory,
    digest: toDigest(model.name, model.sha256),
  };
}

const LISTENING_ADDRESS = '0.0.0.0';

interface ChatCompletionOptions {
  server: InferenceServer;
  modelInfo: ModelInfo;
  messages: ChatCompletionMessageParam[];
  stream: boolean;
  onStreamResponse: (response: Stream<OpenAI.Chat.Completions.ChatCompletionChunk>) => Promise<void>;
  onNonStreamResponse: (response: OpenAI.Chat.Completions.ChatCompletion) => void;
}

export class ApiServer implements Disposable {
  #listener?: Server;

  constructor(
    private extensionContext: podmanDesktopApi.ExtensionContext,
    private modelsManager: ModelsManager,
    private catalogManager: CatalogManager,
    private inferenceManager: InferenceManager,
    private configurationRegistry: ConfigurationRegistry,
    private containerRegistry: ContainerRegistry,
  ) {}

  protected getListener(): Server | undefined {
    return this.#listener;
  }

  async init(): Promise<void> {
    const app = express();

    const router = express.Router();
    router.use(express.json());

    // validate requests / responses based on openapi spec
    router.use(
      OpenApiValidator.middleware({
        apiSpec: this.getSpecFile(),
        validateRequests: true,
        validateResponses: {
          onError: (error, body, req) => {
            console.error(`Response body fails validation: `, error);
            console.error(`Emitted from:`, req.originalUrl);
            console.error(body);
          },
        },
      }),
    );

    router.use((err: HttpError, _req: OpenApiRequest, res: Response, _next: NextFunction) => {
      // format errors from validator
      res.status(err.status || 500).json({
        message: err.message,
        errors: err.errors,
      });
    });

    // declare routes
    router.get('/version', this.getVersion.bind(this));
    router.get('/tags', this.getModels.bind(this));
    router.post('/pull', this.pullModel.bind(this));
    router.post('/show', this.show.bind(this));
    router.post('/generate', this.generate.bind(this));
    router.post('/chat', this.chat.bind(this));
    router.get('/ps', this.ps.bind(this));
    app.get('/', (_res, res) => res.sendStatus(200)); //required for the ollama client to work against us
    app.use('/api', router);

    // OpenAI compatible API, proxied to the inference server.
    // Requests are validated against api/openapi.yaml (which only describes the fields required by the proxy:
    // any other OpenAI field is allowed and passed through as is). Responses are not validated, as they are
    // streamed from the inference server unchanged.
    const v1Router = express.Router();
    v1Router.use(express.json({ limit: '50mb' }));
    v1Router.use(
      OpenApiValidator.middleware({
        apiSpec: this.getSpecFile(),
        validateRequests: { allowUnknownQueryParameters: true },
        validateResponses: false,
        // unknown routes are answered by the 404 handler below, in the OpenAI error format
        ignoreUndocumented: true,
      }),
    );
    v1Router.get('/models', this.listOpenAIModels.bind(this));
    v1Router.post('/chat/completions', this.openAIChatCompletionsProxy.bind(this));
    v1Router.use((_req: Request, res: Response) => {
      this.sendOpenAIError(res, 404, 'Not found', 'invalid_request_error', 'not_found');
    });
    // handles the errors from the body parser and from the validator,
    // the 4 parameters are required for express to treat this as an error handler
    v1Router.use((err: BodyParserError, _req: Request, res: Response, _next: NextFunction) => {
      const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
      this.sendOpenAIError(
        res,
        status,
        err.message ?? 'Internal server error',
        status < 500 ? 'invalid_request_error' : 'server_error',
        err.type,
      );
    });
    app.use('/v1', v1Router);
    app.use('/spec', this.getSpec.bind(this));

    // get swagger-ui path from dist/swagger-ui
    const swaggerPath = resolve(getAbsoluteFSPath(), 'swagger-ui');

    app.use(
      '/api-docs/:portNumber',
      function (req: SwaggerRequest, res: Response, next: NextFunction) {
        if (req.path.startsWith('/swagger-ui') && req.path !== '/swagger-ui-init.js') {
          // serve the swagger-ui-dist file from swaggerPath
          // use the root option: sendFile rejects (404) absolute paths containing a dot-prefixed directory,
          // such as the ~/.local/share/... folder where Podman Desktop installs extensions
          res.sendFile(req.path, { root: swaggerPath });
          return;
        }
        const copyOpenAiJson = structuredClone(openAiApi);
        // Extract the port number from the route parameter and set it as the server URL
        const portNumber = req.params.portNumber;
        copyOpenAiJson.servers = [{ description: 'AI Lab Inference Server', url: `http://localhost:${portNumber}` }];
        req.swaggerDoc = copyOpenAiJson;

        next();
      },
      swaggerUi.serveFiles(openAiApi),
      swaggerUi.setup(),
    );

    const server = http.createServer(app);
    let listeningOn = this.configurationRegistry.getExtensionConfiguration().apiPort;
    server.on('error', () => {
      this.displayApiError(listeningOn);
    });
    if (listeningOn === PREFERENCE_RANDOM_PORT) {
      getFreeRandomPort(LISTENING_ADDRESS)
        .then((randomPort: number) => {
          listeningOn = randomPort;
          this.#listener = server.listen(listeningOn, LISTENING_ADDRESS);
        })
        .catch((e: unknown) => {
          console.error('unable to get a free port for the api server', e);
        });
    } else {
      this.#listener = server.listen(listeningOn, LISTENING_ADDRESS);
    }
  }

  displayApiError(port: number): void {
    const apiStatusBarItem = podmanDesktopApi.window.createStatusBarItem();
    apiStatusBarItem.text = `AI Lab API listening error`;
    apiStatusBarItem.command = SHOW_API_ERROR_COMMAND;
    this.extensionContext.subscriptions.push(
      podmanDesktopApi.commands.registerCommand(SHOW_API_ERROR_COMMAND, async () => {
        const address = `http://localhost:${port}`;
        await podmanDesktopApi.window.showErrorMessage(
          `AI Lab API failed to listen on\n${address}\nYou can change the port in the Preferences then restart the extension.`,
          'OK',
        );
      }),
      apiStatusBarItem,
    );
    apiStatusBarItem.show();
  }

  private getFile(filepath: string): string {
    // when plugin is installed, the file is placed in the plugin directory (~/.local/share/containers/podman-desktop/plugins/<pluginname>/)
    const prodFile = path.join(__dirname, filepath);
    if (existsSync(prodFile)) {
      return prodFile;
    }
    // return dev file
    return path.join(__dirname, '..', '..', filepath);
  }

  getSpecFile(): string {
    return this.getFile('../api/openapi.yaml');
  }

  getPackageFile(): string {
    return this.getFile('../package.json');
  }

  dispose(): void {
    this.#listener?.close();
  }

  private doErr(res: Response, message: string, err: unknown): void {
    res.status(500).json({
      message,
      errors: [err instanceof Error ? err.message : err],
    });
  }

  getSpec(_req: Request, res: Response): void {
    try {
      const spec = this.getSpecFile();
      readFile(spec, 'utf-8')
        .then(content => {
          res.status(200).type('application/yaml').send(content);
        })
        .catch((err: unknown) => this.doErr(res, 'unable to get spec', err));
    } catch (err: unknown) {
      this.doErr(res, 'unable to get spec', err);
    }
  }

  getVersion(_req: Request, res: Response): void {
    try {
      const pkg = this.getPackageFile();
      readFile(pkg, 'utf-8')
        .then(content => {
          const json = JSON.parse(content);
          res.status(200).json({ version: `v${json.version}` });
        })
        .catch((err: unknown) => this.doErr(res, 'unable to get version', err));
    } catch (err: unknown) {
      this.doErr(res, 'unable to get version', err);
    }
  }

  getModels(_req: Request, res: Response): void {
    try {
      const models = this.modelsManager
        .getModelsInfo()
        .filter(model => this.modelsManager.isModelOnDisk(model.id))
        .map(model => asListModelResponse(model));
      res.status(200).json({ models: models });
    } catch (err: unknown) {
      this.doErr(res, 'unable to get models', err);
    }
  }

  private sendOpenAIError(res: Response, status: number, message: string, type: OpenAIErrorType, code?: string): void {
    // the OpenAI error format requires `code` to be present, with a null value when there is none
    // eslint-disable-next-line no-null/no-null
    res.status(status).json({ error: { message, type, code: code ?? null } });
  }

  listOpenAIModels(_req: Request, res: Response): void {
    try {
      const data = this.modelsManager
        .getModelsInfo()
        .filter(model => this.modelsManager.isModelOnDisk(model.id))
        .map(model => asOpenAIModel(model));
      res.status(200).json({ object: 'list', data });
    } catch (err: unknown) {
      this.sendOpenAIError(
        res,
        500,
        `unable to get models: ${err instanceof Error ? err.message : String(err)}`,
        'server_error',
      );
    }
  }

  private streamLine(res: Response, obj: unknown): void {
    res.write(JSON.stringify(obj) + '\n');
  }

  private sendResult(res: Response, obj: unknown, code: number, stream: boolean): void {
    // eslint-disable-next-line sonarjs/no-selector-parameter
    if (stream) {
      this.streamLine(res, obj);
    } else {
      res.status(code).json(obj);
    }
  }

  pullModel(req: Request, res: Response): void {
    const modelName = req.body['model'] ?? req.body['name'];
    let stream: boolean = true;
    if ('stream' in req.body) {
      stream = req.body['stream'];
    }
    let modelInfo: ModelInfo;

    if (stream) {
      this.streamLine(res, { status: 'pulling manifest' });
    }

    try {
      modelInfo = this.catalogManager.getModelByName(modelName);
    } catch {
      this.sendResult(res, { error: 'pull model manifest: file does not exist' }, 500, stream);
      res.end();
      return;
    }

    if (this.modelsManager.isModelOnDisk(modelInfo.id)) {
      this.sendResult(
        res,
        {
          status: 'success',
        },
        200,
        stream,
      );
      res.end();
      return;
    }

    const abortController = new AbortController();
    const downloader = this.modelsManager.createDownloader(modelInfo, abortController.signal);

    if (stream) {
      downloader.onEvent(event => {
        if (isProgressEvent(event) && event.id === modelName) {
          this.streamLine(res, {
            status: `pulling ${modelInfo.sha256}`,
            digest: `sha256:${modelInfo.sha256}`,
            total: event.total,
            completed: Math.round((event.total * event.value) / 100),
          });
        }
      }, this);
    }

    downloader
      .perform(modelName)
      .then(async () => {
        await this.modelsManager.getLocalModelsFromDisk();
        await this.modelsManager.sendModelsInfo();
        this.sendResult(
          res,
          {
            status: 'success',
          },
          200,
          stream,
        );
      })
      .catch((err: unknown) => {
        this.sendResult(
          res,
          {
            error: String(err),
          },
          500,
          stream,
        );
      })
      .finally(() => {
        res.end();
      });
  }

  show(req: Request, res: Response): void {
    res.status(200).json({});
    res.end();
  }

  // makeServerAvailable checks if an inference server for the model exists and is started
  // if not, it creates and/or starts it, and wait for the service to be healthy
  private async makeServerAvailable(modelInfo: ModelInfo): Promise<InferenceServer> {
    let servers = this.inferenceManager.getServers();
    let server = servers.find(s => s.models.map(mi => mi.id).includes(modelInfo.id));
    if (!server) {
      const config = await withDefaultConfiguration({
        modelsInfo: [modelInfo],
      });
      await this.inferenceManager.createInferenceServer(config);
    } else if (server.status === 'stopped') {
      await this.inferenceManager.startInferenceServer(server.container.containerId);
    } else {
      return server;
    }
    servers = this.inferenceManager.getServers();
    server = servers.find(s => s.models.map(mi => mi.id).includes(modelInfo.id));
    if (!server) {
      throw new Error('unable to start inference server');
    }

    // wait for the container to be healthy
    return new Promise(resolve => {
      const disposable = this.containerRegistry.onHealthyContainerEvent(event => {
        if (event.id !== server.container.containerId) {
          return;
        }
        disposable.dispose();
        resolve(server);
      });
      if (server.status === 'running' && server.health?.Status === 'healthy') {
        disposable.dispose();
        resolve(server);
      }
    });
  }

  // openAIChatCompletionsProxy resolves the model, makes sure its inference server is available,
  // then forwards the request as is (only `model` is rewritten) to the inference server OpenAI API
  // and streams the upstream response back to the client.
  async openAIChatCompletionsProxy(req: Request, res: Response): Promise<void> {
    try {
      const body: unknown = req.body;
      if (typeof body !== 'object' || !body || Array.isArray(body)) {
        this.sendOpenAIError(res, 400, 'request body must be a JSON object', 'invalid_request_error');
        return;
      }
      const modelName: unknown = (body as Record<string, unknown>)['model'];
      if (typeof modelName !== 'string' || modelName.length === 0) {
        this.sendOpenAIError(res, 400, `'model' is required`, 'invalid_request_error', 'missing_model');
        return;
      }

      let modelInfo: ModelInfo;
      try {
        modelInfo = this.catalogManager.getModelByName(modelName);
      } catch {
        this.sendOpenAIError(
          res,
          404,
          `model "${modelName}" does not exist`,
          'invalid_request_error',
          'model_not_found',
        );
        return;
      }
      if (!this.modelsManager.isModelOnDisk(modelInfo.id)) {
        this.sendOpenAIError(
          res,
          404,
          `model "${modelName}" not found, try pulling it first`,
          'invalid_request_error',
          'model_not_found',
        );
        return;
      }

      let server: InferenceServer;
      try {
        server = await this.makeServerAvailable(modelInfo);
      } catch (err: unknown) {
        this.sendOpenAIError(
          res,
          500,
          err instanceof Error ? err.message : String(err),
          'server_error',
          'inference_server_unavailable',
        );
        return;
      }

      // the client may have gone while the inference server was starting
      if (res.destroyed || res.writableEnded) {
        return;
      }

      // abort the upstream request if the client disconnects before the response is complete
      // (res is used instead of req, as req emits 'close' as soon as its body has been read)
      const controller = new AbortController();
      res.on('close', () => {
        if (!res.writableFinished) {
          controller.abort();
        }
      });

      const baseUrl = server.labels?.['api'] ?? `http://localhost:${server.connection.port}/v1`;
      const url = `${baseUrl.replace(/\/$/, '')}/chat/completions`;

      let upstream: globalThis.Response;
      try {
        upstream = await fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: req.headers.accept ?? '*/*',
          },
          body: JSON.stringify({ ...body, model: modelInfo.name }),
          signal: controller.signal,
        });
      } catch (err: unknown) {
        if (controller.signal.aborted) {
          return;
        }
        this.sendOpenAIError(
          res,
          502,
          `unable to reach the inference server: ${err instanceof Error ? err.message : String(err)}`,
          'server_error',
          'upstream_unreachable',
        );
        return;
      }

      res.status(upstream.status);
      const contentType = upstream.headers.get('content-type');
      if (contentType) {
        res.setHeader('content-type', contentType);
      }
      if (contentType?.includes('text/event-stream')) {
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders();
      }

      if (!upstream.body) {
        res.end();
        return;
      }
      const stream = Readable.fromWeb(upstream.body as ReadableStream);
      stream.on('error', (err: unknown) => {
        if (!controller.signal.aborted) {
          console.error(`error while streaming the inference server response: ${err}`);
        }
        res.destroy();
      });
      stream.pipe(res);
    } catch (err: unknown) {
      console.error(`unable to proxy chat completion request: ${err}`);
      if (res.headersSent) {
        res.destroy();
        return;
      }
      this.sendOpenAIError(res, 500, err instanceof Error ? err.message : String(err), 'server_error');
    }
  }

  // openAIChatCompletions executes a chat completion on an OpenAI compatible API
  private async openAIChatCompletions(options: ChatCompletionOptions): Promise<void> {
    if (!options.modelInfo.file) {
      throw new Error('model info has undefined file.');
    }
    const client = new OpenAI({
      baseURL: `http://localhost:${options.server.connection.port}/v1`,
      apiKey: 'dummy',
    });
    const createOptions = {
      messages: options.messages,
      model: options.modelInfo.name,
    };
    // we call `create` with a fixed value of `stream`, to get the specific type of `response`, either Stream<T>, or T
    if (options.stream) {
      const response = await client.chat.completions.create({ ...createOptions, stream: options.stream });
      await options.onStreamResponse(response);
    } else {
      const response = await client.chat.completions.create({ ...createOptions, stream: options.stream });
      options.onNonStreamResponse(response);
    }
  }

  // checkModelAvailability checks if a model is in the catalog
  // AND has been downloaded by the user
  private checkModelAvailability(modelName: string): ModelInfo {
    let modelInfo: ModelInfo;
    try {
      modelInfo = this.catalogManager.getModelByName(modelName);
    } catch {
      throw `chat: model "${modelName}" does not exist`;
    }

    if (!this.modelsManager.isModelOnDisk(modelInfo.id)) {
      throw `chat: model "${modelName}" not found, try pulling it first`;
    }
    return modelInfo;
  }

  // generate first starts the service if necessary
  // If a prompt is given, it runs a chat completion with a single message and returns the result
  generate(req: Request, res: Response): void {
    let stream: boolean = true;
    if ('stream' in req.body) {
      stream = req.body['stream'];
    }

    const prompt = req.body['prompt'];

    const modelName = req.body['model'];
    let modelInfo: ModelInfo;
    try {
      modelInfo = this.checkModelAvailability(modelName);
    } catch (error) {
      this.sendResult(res, { error }, 500, stream);
      res.end();
      return;
    }

    // create/start inference server if necessary
    this.makeServerAvailable(modelInfo)
      .then(async (server: InferenceServer) => {
        if (!prompt) {
          this.sendResult(
            res,
            {
              model: modelName,
              response: '',
              done: true,
              done_reason: 'load',
            },
            200,
            stream,
          );
          res.end();
          return;
        }

        const messages = [
          {
            content: prompt,
            role: 'user',
            name: undefined,
          } as ChatCompletionMessageParam,
        ];

        await this.openAIChatCompletions({
          server,
          modelInfo,
          messages,
          stream,
          onStreamResponse: async response => {
            for await (const chunk of response) {
              res.write(
                JSON.stringify({
                  model: modelName,
                  response: chunk.choices[0].delta.content ?? '',
                  done: chunk.choices[0].finish_reason === 'stop',
                  done_reason: chunk.choices[0].finish_reason === 'stop' ? 'stop' : undefined,
                }) + '\n',
              );
            }
            res.end();
          },
          onNonStreamResponse: response => {
            res.status(200).json({
              model: modelName,
              response: response.choices[0].message.content ?? '',
              done: true,
              done_reason: 'stop',
            });
            res.end();
          },
        });
      })
      .catch((err: unknown) => console.error(`unable to check if the inference server is running: ${err}`));
  }

  // chat first starts the service if necessary
  // then runs a chat completion and returns the result
  chat(req: Request, res: Response): void {
    let stream: boolean = true;
    if ('stream' in req.body) {
      stream = req.body['stream'];
    }

    const messagesUser: Message[] = req.body['messages'];

    const modelName = req.body['model'];
    let modelInfo: ModelInfo;
    try {
      modelInfo = this.checkModelAvailability(modelName);
    } catch (error) {
      this.sendResult(res, { error }, 500, stream);
      res.end();
      return;
    }

    // create/start inference server if necessary

    this.makeServerAvailable(modelInfo)
      .then(async (server: InferenceServer) => {
        const messages = messagesUser.map(
          message =>
            ({
              name: undefined,
              ...message,
            }) as ChatCompletionMessageParam,
        );

        await this.openAIChatCompletions({
          server,
          modelInfo,
          messages,
          stream,
          onStreamResponse: async response => {
            for await (const chunk of response) {
              res.write(
                JSON.stringify({
                  model: modelName,
                  message: {
                    role: 'assistant',
                    content: chunk.choices[0].delta.content ?? '',
                  },
                  done: chunk.choices[0].finish_reason === 'stop',
                  done_reason: chunk.choices[0].finish_reason === 'stop' ? 'stop' : undefined,
                }) + '\n',
              );
            }
            res.end();
          },
          onNonStreamResponse: response => {
            res.status(200).json({
              model: modelName,
              message: {
                role: 'assistant',
                content: response.choices[0].message.content ?? '',
              },
              done: true,
              done_reason: 'stop',
            });
            res.end();
          },
        });
      })
      .catch((err: unknown) => console.error(`unable to check if the inference server is running: ${err}`));
  }

  ps(_req: Request, res: Response): void {
    try {
      const models = this.inferenceManager
        .getServers()
        .filter(server => server.status === 'running')
        .flatMap(server => server.models)
        .map(model => asProcessModelResponse(model));
      res.status(200).json({ models });
    } catch (err: unknown) {
      this.doErr(res, 'unable to ps', err);
    }
  }
}
