# Migration guide

## ℹ️ ApplicationCatalog

Before **Podman AI Lab** `v1.2.0` the [user-catalog](./PACKAGING-GUIDE.md#applicationcatalog) was not versioned.
Starting from `v1.2.0` the user-catalog require to have a `version` property.

> [!NOTE]
> The `user-catalog.json` file can be found in `~/.local/share/containers/podman-desktop/extensions-storage/redhat.ai-lab`.

The list of catalog versions can be found in [packages/backend/src/utils/catalogUtils.ts](https://github.com/containers/podman-desktop-extension-ai-lab/blob/main/packages/backend/src/utils/catalogUtils.ts)

The catalog has its own version number, as we may not require to update it with every update. It will follow semantic versioning convention.

## `None` to Catalog `1.0`

`None` represents any catalog version prior to the first versioning.

Version `1.0` of the catalog adds an important property to models `backend`, defining the type of framework required by the model to run (E.g. LLamaCPP, WhisperCPP).

### 🛠️ How to migrate

You can either delete any existing `user-catalog` by deleting the `~/.local/share/containers/podman-desktop/extensions-storage/redhat.ai-lab/user-catalog.json`.

> [!WARNING]
> This will remove the models you have imported from the catalog. You will be able to import it again afterward.

If you want to keep the data, you can migrate it by updating certain properties within the recipes and models fields.

### Recipes

The recipe object has a new property `backend` which defines which framework is required.
Value accepted are `llama-cpp`, `whisper-cpp` and `none`.

A recipe supporting several frameworks can use the `backends` property instead, an array of the same values (E.g. `"backends": ["llama-cpp", "openvino"]`). Models using any of the listed backends can be used with the recipe. A recipe cannot define both `backend` and `backends`.

Moreover, the `models` property has been changed to `recommended`.

> [!TIP]
> Before Podman AI Lab version v1.2 recipes uses the `models` property to list the models compatible. Now all models using the same `backend` could be used. We introduced `recommended` to highlight certain models.

**Example**

```diff
{
  "version": "1.0",
  "recipes": [{
    "id": "chatbot",
    "description" : "This is a Streamlit chat demo application.",
    "name" : "ChatBot",
    "repository": "https://github.com/containers/ai-lab-recipes",
-   "models": [
+   "recommended": [
      "hf.ibm-granite.granite-4.0-micro-GGUF"
-   ]
+   ],
+   "backend": "llama-cpp"
  }],
  "models": [],
  "categories": []
}
```

### Models

The model object has also the new property `backend`, which defines which framework is required.
A model supporting several frameworks can use the `backends` property instead, an array of the same values in order of preference (E.g. `"backends": ["llama-cpp", "openvino"]`). The inference runtime can be selected when creating a model service, a playground or starting a recipe. By default, the first backend listed having an available inference provider is used; when starting a recipe, the first one that is also supported by the recipe. A model is served by a single inference server: an existing one is reused by playgrounds and recipes, and a recipe cannot be started if it does not support the backend of the existing inference server. A model cannot define both `backend` and `backends`.
Additionally, we have enhanced security by introducing a new optional `sha256` property.

> [!TIP]
> To get the sha256 of a model, you can use the `sha256sum [model-file]` command in a terminal.

**Example**

```diff
{
  "version": "1.0",
  "recipes": [],
  "models": [{
    "id": "hf.ibm-granite.granite-4.0-micro-GGUF",
    "name": "ibm-granite/granite-4.0-micro-GGUF",
    "description": "# IBM Granite 4.0 Micro",
    "hw": "CPU",
    "registry": "Hugging Face",
    "license": "Apache-2.0",
    "url": "https://huggingface.co/ibm-granite/granite-4.0-micro-GGUF/resolve/397e2dcbd97dcdfa016934bffed65cf5df3ca55f/granite-4.0-micro-Q4_K_M.gguf",
    "memory": 2100000000,
    "properties": {
      "jinja": "true"
-   }
+   },
+   "sha256": "6c02683809a8dc4eb05c78d44bc63bcd707703b078998fa58829c858ab337bb0",
+   "backend": "llama-cpp"
  }],
  "categories": []
}
```
