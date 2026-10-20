# Task 2 implementation report

Implemented the That Open import, persisted Fragments reopen and full-resolution analysis geometry contract in `web/src/model/`. The existing implementation and proof were retained during the finishing pass; that pass connected stored reopen to the development client's exported `readArtifact` helper and reran verification.

## Delivered contract

- `importModel(File, {projectId, signal, onProgress})` produces IFC/Fragments/mesh blobs and a manifest recording source/import identity, original units, column-major model-to-project transform, bounds, GUID/type/name inventory, scalar buffer layouts, warnings and SHA-256 artifact inventory.
- `loadModel(prepared | stored, host)` verifies artifact SHA-256 before constructing a native Fragments/Three runtime. Stored assets use `readArtifact(artifactId)` and reopen without an IFC importer.
- Analysis positions are Float64 project metres/Z-up. Uint32 triangle indices and triangle-element indices retain model version/GUID association. Geometry is extracted from persisted Fragments at `CurrentLod.GEOMETRY`, applying each sample transform and the project-frame transform once; visible render tiles never supply analysis buffers.
- Runtime supplies selection/focus/isolation/clipping, property access, camera presets/category colors, scan/results display and alignment. `getAnalysisMesh` returns independent copies. Dispose releases workers/canvas/render resources and tolerates repeated calls.
- Import cancellation includes pre-abort, conversion abort and replacement within the same project. Cached overlay visibility and clipping apply when scan/results arrive asynchronously.

## Verified engine compatibility and precision

Exact package versions are Fragments 3.4.8, Components 3.4.9, Three 0.182.0, camera-controls 3.1.2 and web-ifc 0.0.77. Peer-compatible web-ifc 0.0.78 failed actual conversion with a StreamMeshes argument-count error, so it is deliberately pinned to the tested version. Package/lock and Vite integration are coordinated with the UI deliverable.

Fragments 3.4.8 hardcodes occurrence placement rounding that failed the 1-mm arbitrary-angle fixture. The project-local build plugin asserts the complete upstream source SHA-256 plus one exact replacement site and raises placement precision to 1e9. It leaves node_modules untouched. The versioned patch ID enters asset identity. Public plane precision is 1e6 and CIRCLE_SEGMENTS is explicitly 128. The research note records the API evidence, failure, correction, package maintenance burden and limits.

## Verification

Fresh finishing-pass commands all exited 0:

- `npm run test:model` after the development-client integration: five exact required classes/GUIDs, 120 vertices/60 triangles; all bounds within 0.001 m at million-metre translations with 37-degree/20-metre placements and reused geometry; 0/10/40-mm exact triangle distances and 20-mm classification; deterministic identity/Fragments/mesh, changed-source identity, artifact tampering rejection, viewport-hit/analysis agreement, clip/isolation picking, analysis hash stability under display changes, cancellation/replacement, stored reopen with importer disabled, overlay visibility/clipping, canvas cleanup and zero live workers after disposal.
- `npx tsc --noEmit --strict --target ES2022 --lib ES2022,DOM,DOM.Iterable --module ESNext --moduleResolution Bundler --skipLibCheck web/src/model/index.ts web/src/model/import-worker.ts web/src/model/contracts.ts web/src/model/config.ts`.
- `npm run build` and `npm run test:ifc`: retained legacy browser worker/WASM, Python-mapped GUID/properties, clipped picking and unchanged source SHA-256 with web-ifc 0.0.77.

The browser fixture emits a Three multiple-instances warning because its independent test-math module is separately bundled; this is not an assertion failure. No extra geometry research or workshop re-conversion was repeated in the finishing pass.

The earlier actual workshop proof is recorded in `docs/research/thatopen-model-pipeline.md`: 2.989 s, all 30 represented elements across nine classes, 61,044 vertices/38,640 triangles, no missing represented-GUID warnings, 283,683-byte Fragments and 2,083,296-byte mesh. Per-GUID comparison explains changed curved tessellation while planar bounds agree below 0.001 mm. Ignored detailed artifacts remain in `.hemyrso/verification-thatopen/`; the original IFC source hash is unchanged.

## Remaining limits and handoff

Only unambiguous project SI metre/prefix units are accepted. Source/derived 256-MiB limits do not bound browser memory. Very large models require a separate streaming and render-origin design. Scan GPU coordinates are Float32 display data; measured geometry remains Float64. Persisted missing-geometry warnings are surfaced rather than silently claiming universal semantic coverage. Hosted identity/storage and multi-user deployment remain follow-on work.

Independent review should inspect the geometry/coordinate and version contracts, precision patch/source assertion, native runtime lifecycle and stored reopen. The UI/package owner supplies production Vite worker/WASM packaging, while service fixes supply the consumed artifact helper.

## Navigation follow-up

Added `getNavigation(): Promise<NavigationNode>` with GUID/name/type/renderable/children using the installed public `getSpatialStructure`, `getLocalIds`, `getGuidsByLocalIds` and `getItemsData` APIs. The synthetic engine root is unwrapped to the real single IFC project. Rendered entities without spatial containment remain searchable as additional project children; this is navigation placement, not persisted IFC containment metadata. All real spatial-container GUIDs now resolve in properties and selection without changing the canonical rendered mesh-element mapping. Focus/isolate reject containers without renderable geometry before changing visibility. BufferLayout.count explicitly remains scalar count, with positions taking 8 bytes per XYZ scalar.

TDD evidence: added actual browser assertions first; `npm run test:model` failed with `TypeError: runtime.getNavigation is not a function`. After implementation the complete command exited 0, proving real project name/GUID/properties, container selection, safe container focus/isolate rejection and rendered GUID navigation coverage alongside all existing geometry/lifecycle cases. The standalone strict model TypeScript command above also exited 0. Navigation does not change importer settings or asset identity.

## Focus and resize visual follow-up

Actual workshop QA exposed a slab focused edge-on and a blank mobile viewport immediately after desktop-to-mobile resize. Source investigation confirmed camera-controls `fitToBox` explicitly rounds the current viewing direction to cardinal axes. The replacement fits the bounds' enclosing sphere, retaining the current camera angle while centering and sizing the selected geometry.

Fragments already fingerprints the camera frustum/projection on regular updates. The blank resize was reproduced without missing Fragment invalidation: `WebGLRenderer.setSize` clears the drawing buffer, and a delayed animation frame leaves it blank between resize and the next paint. Resize now renders the current scene immediately after updating camera aspect/projection. Regular Fragments updates continue refreshing view-dependent geometry.

Regression evidence used the real browser/runtime and observed camera pose through a test-only build hook. First RED: focusing the thin IFC slab from isometric changed the camera quaternion. After the sphere fix, a second RED asserted fewer than 1,000 painted pixels after resizing to 390x360 with animation callbacks delayed two seconds. After immediate redraw, `npm run test:model` exited 0 with `PASS angle-preserving focus and painted resized viewport`, alongside all earlier model/overlay/lifecycle assertions. Screenshot pixels are decoded and counted, so data-ready state alone cannot satisfy this regression. The strict standalone model TypeScript command exited 0. No asset identity, geometry or persisted data changed.
