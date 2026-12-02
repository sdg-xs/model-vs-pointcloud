# That Open IFC data and navigation

Checked 2026-10-19 against official documentation, tagged source, npm metadata and the published tarball. Research only; no package installed.

## Scope and package

Recommendation: add only `web-ifc` for IFC data in a dedicated browser worker. Keep the current Three.js display geometry, Python IFC/E57/distance processing, persisted GlobalIds and BIMvsCloud interface. A Components/Fragments migration adds unnecessary scope for this extension. That Open identifies web-ifc as its standalone IFC reader/writer in its [engine documentation](https://thatopen.github.io/engine_web-ifc/docs/); the broader platform is described in the [platform introduction](https://docs.thatopen.com/intro).

The [official npm latest metadata](https://registry.npmjs.org/web-ifc/latest) returned **0.0.78**. Pin this exact version. Its [published tarball](https://registry.npmjs.org/web-ifc/-/web-ifc-0.0.78.tgz) was downloaded to a temporary directory and inspected, without installing it. Package exports select `web-ifc-api.js` for ESM imports and `web-ifc-api-node.js` for Node/require. Use `import { IfcAPI } from "web-ifc"` with a browser bundler; the old `web-ifc/web-ifc-api.js` deep import is not exported. WASM subpaths are exported. The tarball contains `web-ifc.wasm`, `web-ifc-mt.wasm`, and `web-ifc-node.wasm`; although its manifest lists `web-ifc-mt.worker.js`, that file is absent from this tarball. Do not assume old documentation's worker file list matches this release. [Tagged package manifest](https://github.com/ThatOpen/engine_web-ifc/blob/0.78/package.json).

## Verified API

The following follows the [IfcAPI reference](https://thatopen.github.io/engine_web-ifc/docs/classes/web-ifc.IfcAPI.html) and [0.78 API source](https://github.com/ThatOpen/engine_web-ifc/blob/0.78/src/ts/web-ifc-api.ts). Published declarations were also checked.

```js
import { IfcAPI } from "web-ifc";

const api = new IfcAPI();
api.SetWasmPath(new URL("./", self.location.href).href, true);
await api.Init(undefined, true); // force single-thread WASM inside our worker
const modelID = api.OpenModel(new Uint8Array(ifcBytes));
if (modelID < 0) throw new Error("IFC could not be opened");

const id = api.GetExpressIdFromGuid(modelID, guid);
if (typeof id === "number") {
  const roundtrip = api.GetGuidFromExpressId(modelID, id);
  // query properties using id; persist guid, never modelID or id
}

api.CloseModel(modelID); // on model replacement
api.Dispose(); // on final worker shutdown; Init required before reuse
```

`SetWasmPath(path, absolute = false)` appends the requested filename: use a directory ending in `/`. `Init(customLocateFileHandler?, forceSingleThread = false)` must finish before parsing. `OpenModel(data: Uint8Array, settings?)` is synchronous and can return `-1`. Model ID zero is valid. Both GUID lookup declarations return `string | number | undefined`; narrow results before use. Lookups lazily build a cached bidirectional map, but **the checked implementation indexes only IfcElement subtypes**. Spatial project/site/building/storey nodes need their `GlobalId.value` read from their properties; do not expect the convenience lookup to cover them. `CloseModel` clears its GUID cache and releases model data; `Dispose` closes all models and clears the WASM instance reference. Terminate the owning worker to release its entire execution context.

## Property helpers

These methods belong to `api.properties`, return promises, and are documented in the [Properties reference](https://thatopen.github.io/engine_web-ifc/docs/classes/Properties.Properties.html). Semantics were checked against [0.78 property source](https://github.com/ThatOpen/engine_web-ifc/blob/0.78/src/ts/helpers/properties.ts).

```js
const tree = await api.properties.getSpatialStructure(modelID, false);
const item = await api.properties.getItemProperties(modelID, id, false, false);
const psets = await api.properties.getPropertySets(modelID, id, true, false);
const typePsets = await api.properties.getPropertySets(modelID, id, true, true);
const materials = await api.properties.getMaterialsProperties(modelID, id, true, false);
const typeMaterials = await api.properties.getMaterialsProperties(modelID, id, true, true);
const types = await api.properties.getTypeProperties(modelID, id, true);
```

The spatial tree has `{expressID, type, children}`; `includeProperties=true` adds item properties throughout the tree and increases work. It follows aggregation and spatial containment from the first IfcProject. Fetch labels/GlobalIds selectively or use the enriched tree when the actual model permits it. Item arguments are `recursive`, then `inverse`; start without either. For other helpers, recursion expands nested entities. Element ID `0` means model-wide queries, so never use it for an unresolved selection. The fourth pset/material argument switches to type-level results; it does **not** merge occurrence and type results. Query both when needed. Property helpers expose IFC wrappers such as `{value: ...}` and references; normalize data for UI text rather than rendering raw objects. Missing relationships return empty arrays.

## Local build and CSP

Recommendation for this esbuild application: bundle the application's worker separately with browser platform and ESM format; construct it from a same-origin static URL with `{type: "module"}`. Copy `node_modules/web-ifc/web-ifc.wasm` beside that worker during build. Keep JS and WASM from the same pinned package. Serve WASM as `application/wasm`, allow same-origin fetches, and test the emitted assets in a real browser. Force single-thread mode as above; an application worker already isolates synchronous parsing from the UI, without cross-origin isolation or pthread asset setup. The [tagged Init implementation](https://github.com/ThatOpen/engine_web-ifc/blob/0.78/src/ts/web-ifc-api.ts#L386) otherwise attempts multithreading when `self.crossOriginIsolated` is true.

The existing `script-src 'self'` blocks WASM compilation under CSP. Set `script-src 'self' 'wasm-unsafe-eval'`, preserve `connect-src 'self'`, and explicitly allow `worker-src 'self'`. Apply the policy to the worker script response as well. Broad JavaScript `unsafe-eval` is unnecessary. These controls follow the [W3C CSP WebAssembly integration](https://www.w3.org/TR/CSP3/#wasm-integration) and [worker-src directive](https://www.w3.org/TR/CSP3/#directive-worker-src).

Retain a project generation token on worker requests/responses and ignore stale results. On replacement, close the prior model and terminate its worker; on parser failure, keep the existing review/comparison workflow available. These are application integration recommendations, not web-ifc API guarantees.
