# Task 3 implementation report

Implemented the upload workspace persistence and analysis bridge using a development-only AssetStore subclass. Legacy local-path APIs and existing numerical/review behavior remain available. No cloud SDK or hosted service contracts were assumed.

## Contracts

- Consumes the actual Task 2 `web/src/model/contracts.ts` layout: PreparedModelAssets has `manifest` and `files.ifc/fragments/mesh`; stored ModelAssetSet has `kind: stored`, the unchanged validated manifest and server-generated artifact descriptors.
- Model multipart fields: projectId, expected (JSON), manifest (JSON), ifc, fragments, mesh. Scan multipart fields: projectId, expected (JSON), file.
- Expected version object is `{projectId, modelVersionId, scanVersionId, alignmentRevision}`. Versions may be null before assets exist. It is mandatory for every new-workspace upload/alignment/compare/finding/review mutation and checked again immediately before upload publication. Legacy actions remain compatible without it.
- Artifact URL is `/api/assets/{artifactId}`. Artifact IDs are server-generated UUIDs, registry access is scoped to the active workspace, and bytes are hash checked before serving/restoring. Multipart filenames are ignored as paths.
- Mesh is packed little-endian Float64 XYZ then Uint32 indices then Uint32 triangle-to-element indices, with exact count/offset/length checks. Mesh coordinates are already project metres Z-up and are never transformed again. ModelManifest.modelToProject is column-major; legacy alignment matrices are nested row-major. React agent was notified of the required runtime transpose.
- ProjectClient includes all requested methods plus getGeometry/setAlignment/resetAlignment. It sends expected versions from its cached viewed state, preserving server rejection of stale actions. Findings type includes optional modelVersionId/scanVersionId.

## Persistence and analysis behavior

Server-created `.hemyrso/workspaces/{uuid}` directories persist empty workspaces and either upload order. Stage directories are cleaned after failures, cancellation/disconnection, publication or reopen after interruption; recursive cleanup verifies its absolute target stays directly inside the selected workspace. Declared-length and chunked HTTP bodies are bounded during multipart parsing, followed by per-file bounded reads. Defaults are 256 MiB per model artifact and 1 GiB scan; the service's AssetStore limit properties are configurable at the boundary and exposed in workspace state.

A publication transaction rolls back project state and newly moved artifact files if manifest publication fails. Model version identities cannot be reused. Decoding failures retain the imported model for scan retry. Model/scan replacement resets confirmation and the active overlay while preserving old runs/findings.

Comparison consumes the uploaded full-resolution triangle mesh through the existing exact triangle algorithm. IFC, Fragments, analysis mesh and scan SHA-256 are verified both before work and before publishing. Each run snapshots model/scan versions, all artifact hashes, converter/importer/coordinate provenance and element identities. Historical result retrieval uses runId; alignment changes leave those results available without restoring them as the active overlay. Workspace state/results redact filesystem source paths. Findings and CSV preserve model/scan versions. Legacy conversion provenance is explicitly identified for newly created legacy projects without rewriting prior runs.

The application can select the native built frontend with create_app(static_directory='web/dist') or HEMYRSO_FRONTEND; default remains frontend/dist. Path containment is tested. The controller owns launcher integration and legacy build selection.

## RED/GREEN evidence

- Initial empty-workspace test failed because POST /api/workspaces returned 405; implemented registry/create/list/open and it passed.
- Actual model-upload/manifest tests failed with 405 before the endpoint existed, then passed with exact Task 2 layout.
- NaN positions, invalid vertex indices, source/hash/length mismatch, duplicate/missing GUID and overlapping buffer tests reject publication.
- Body-limit test failed with 400 before early Content-Length rejection; chunked-body test separately failed with 400 before the ASGI byte limiter; both now return 413.
- Simulated disk-full publication initially left a model in memory; the transaction regression now leaves no ready manifest, no model and no published registry entries.
- Reusing a model version initially returned 200; now returns 409.
- A mesh changed during comparison initially published a ready run; before/after hash verification now fails the job and publishes no run.
- Interrupted staging initially survived reopen; locked workspace reopen now cleans it.
- Client request-shape and abort-signal tests exercise the real DevelopmentClient against a fetch transport fixture after the backend endpoint RED/GREEN cycle.

## Fresh final verification

- `./.venv/Scripts/python.exe -m pytest -q`: **40 passed**, baseline 18 plus 22 upload-service tests, 11.61 s.
- `npx tsx web/src/api/development-client.test.ts`: **DevelopmentClient contract checks passed**.
- `npx tsc --noEmit --lib es2022,dom --module esnext --moduleResolution bundler --target es2022 web/src/api/contracts.ts web/src/api/development-client.ts`: exit 0.
- `git diff --check -- hemyrso/assets.py hemyrso/app.py hemyrso/projects.py tests/test_assets.py tests/test_service.py requirements.txt web/src/api`: exit 0.

Known test environment warning: installed Starlette deprecates its httpx TestClient transport. Two intermediate runs under concurrent work exceeded the polling timeout (`test_alignment_revision_and_runs_are_immutable` and `test_upload_roundtrip_and_comparison[True]`); subsequent complete suites passed, including the fresh final run. The wait helper now dumps thread stacks and last state on a future timeout. No timeout was hidden or removed.

The service validates Fragments inventory bytes/hash, not the internal Fragments semantic format in Python; the That Open runtime owns deserialization. The backend numerical tests upload genuine canonical buffers with a deterministic injected E57 decoder; real browser IFC/Fragments and E57 interoperability belongs to the controller's integrated acceptance run. The development API remains single-active-project and loopback/same-origin only.
