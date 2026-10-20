# Task 4 implementation report

Completed the existing native React workspace without replacing the prior implementation. React/Vite/Tailwind mount the That Open/Three.js runtime directly, with HEMY navy/blue styling and locally served Poppins fonts. No iframe or CSP frame-ancestor exception is needed.

## Product workflow

- Project create/open and browser IFC/E57 inputs replace filesystem paths. Conversion/upload progress, cancellation, job polling, actionable errors and retry retain project state.
- The native viewport exposes model/scan/overlay, category colours, camera presets, fit, focus/isolate/show-all and Z clipping. F-to-fit ignores editable controls. Display settings do not alter comparison scope or its denominator.
- Three point pairs solve/reset alignment, and confirmation gates comparison. Results retain version/GUID linkage; selecting measured evidence selects the corresponding IFC element and shows project coordinates, exact-surface distance and properties.
- Reviews save confirmed/dismissed state and notes with the displayed `results.id`. CSV defaults to confirmed findings, with an explicit all-review-states option. Historical reviews remain editable after alignment invalidates the active run.
- Reopen restores model assets, active evidence and saved reviews. Persisted Fragments reopen without another IFC import.

## Ownership and lifecycle

The viewport effect owns one runtime and subscription, disposes on unmount/replacement, and disposes late resolutions. The render loop and model buffers remain outside React state. Project generations and upload aborts prevent previous projects from repopulating the current view; serialized project opens preserve the final requested project. Clearing the disposed runtime when changing projects fixes the reproduced blank-root failure. A per-selection request counter prevents slower properties from an earlier selection overwriting the latest selection.

The Vite configuration serves WASM and worker assets locally, applies the model task's verified importer precision plugin in development and production, and provides a same-origin `/api` development proxy. Only the two selected local development origins are translated for the backend; foreign origins remain unchanged for backend rejection. The controller owns the real proxy and foreign-origin acceptance checks.

## Verification

Fresh checks after the API serializer carried `run_id`:

- `npm run typecheck`: exit 0.
- `npm run build:web`: exit 0, Vite 7.3.7; all WASM/worker/runtime artifacts emitted locally.
- `npm run test:web`: exit 0, 7.3 seconds. Production build under actual CSP, real IFC/Fragments/canvas and properties with a fixture API: comparison gate, model/version/GUID selection, controls, review/export/reopen, historical notes, failure/retry, cancellation, StrictMode canvas ownership, rapid switching, worker disposal and stale properties.
- `npm run test:model`: exit 0; five IFC classes, 120 vertices/60 triangles plus overlay visibility, clipping inheritance and worker disposal. The dependency emits its known multiple-Three.js warning.
- `npm audit --omit=optional`: zero vulnerabilities.
- `git diff --check` on owned paths: exit 0.

The new browser finding request assertion reproduced RED against the previously built client: missing `run_id` prevented confirmation. After the service task preserved the panel's `results.id`, the same browser assertion passed. Earlier missing-workspace RED history was not recreated during this continuation.

Fresh screenshots were visually inspected at `output/playwright/workspace-desktop.png` (1500 px) and `output/playwright/workspace-mobile.png` (390 px). Panels, controls, model canvas, properties and evidence remain readable; mobile has no horizontal overflow.

The browser suite uses fixture scan decoding/results, so it does not claim real E57 decoder or backend distance interoperability. The controller's complete workshop upload/comparison and real development proxy checks provide that separate integrated acceptance. Hosted Rayfin/Entra/OneLake contracts remain a later verified integration.
