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

export const CONFIG_FILENAME = 'ai-lab.yaml';

// pod labels
export const POD_LABEL_RECIPE_ID = 'ai-lab-recipe-id';
export const POD_LABEL_MODEL_ID = 'ai-lab-model-id';
export const POD_LABEL_MODEL_PORTS = 'ai-lab-model-ports';
export const POD_LABEL_APP_PORTS = 'ai-lab-application-ports';
// the backend of the inference server used by the application, as a model may support several backends
export const POD_LABEL_INFERENCE_TYPE = 'ai-lab-inference-type';

// image labels
export const IMAGE_LABEL_RECIPE_ID = 'ai-lab-recipe-id';
export const IMAGE_LABEL_APP_PORTS = 'ai-lab-application-ports';
export const IMAGE_LABEL_MODEL_SERVICE = 'ai-lab-model-service';
export const IMAGE_LABEL_APPLICATION_NAME = 'ai-lab-application-name';
