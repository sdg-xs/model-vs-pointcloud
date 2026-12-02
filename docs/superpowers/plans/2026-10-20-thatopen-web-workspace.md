# That Open Web Workspace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking. Preserve the user's existing execution preference and active model; do not switch models automatically.

**Goal:** Deliver a native web workspace where That Open processes and reloads BIM models and the coordinator completes the scan-comparison/findings workflow.

**Architecture:** React owns application UI; a That Open runtime owns conversion, Fragments, geometry and model interaction. Storage and analysis adapters persist versioned assets and jobs independently of implementation language. Start with the existing local service as the development adapter, then deliver hosted identity/storage as a separate subsystem.

**Tech Stack:** React, TypeScript, Vite, Tailwind, That Open Components/Fragments/web-ifc, Three.js, browser workers and the existing analysis service behind contracts. Resolve and lock a compatible package set from actual package metadata in Task 2.

**Spec:** `docs/superpowers/specs/2026-10-20-thatopen-web-workspace-design.md`.

**Status:** approved for execution on 2026-10-20. Baseline preserved in `e4541c1`; implementation branch `feat/thatopen-web-workspace`.

## Global constraints

- BIMvsCloud design reference and local Poppins assets remain authoritative.
- That Open owns model conversion; processing language is an implementation choice behind service contracts.
- Project coordinates are metres, Z up; preserve GUID plus model-version identity.
- Sources remain unchanged. Version assets by source hash, importer versions/settings and coordinate policy.
- Keep exact point-to-triangle measurements and explicit alignment confirmation; 20 mm remains a provisional threshold.
- Persist original run provenance. Do not silently reuse legacy comparisons against newly converted geometry.
- Publish source, Fragments, analysis mesh and metadata atomically after validation.
- Bundle compatible workers/WASM/assets locally. Do not use runtime CDN downloads or broaden CSP to generic unsafe-eval.
- Default IFC/derived mesh upload limits: 256 MiB each; scan: 1 GiB, configurable. The browser rejects oversized IFC before reading it into memory.
- The development service remains loopback-only. Hosted rollout and multi-user authorization are a separate plan.

## Review focus

1. Millimetre units, placed/instanced elements and shifted origins must map display and analysis to the same metres; test in Task 2.
2. Old conversion/selection/upload responses must not affect a replacement project; test in Tasks 2â€“4.
3. Clipping, isolation and Fragments LOD must not change analysis geometry or sample scope; test in Tasks 2 and 5.
4. Partial/oversized/cancelled uploads and source changes must not publish mixed artifact sets; test in Task 3.
5. Existing project findings and converter provenance must survive migration, reopen and job failures; test in Tasks 3 and 5.

## Branch and baseline

Current branch is `feat/local-deviation-mvp`, HEAD `413726e`. Five tracked files have final-review changes; `AGENTS.md` and `docs/verification/` are untracked. Do not reset, stash blindly or switch away with these changes unaccounted for.

At execution, inspect the diff, preserve the integration fixes/report and user instruction file in a reviewed baseline commit, then branch as `feat/thatopen-web-workspace`. A separate worktree is optional according to the user's workspace preference; planning itself stays on the current branch. Do not commit unrelated user changes automatically.

## File responsibilities

| Files | Responsibility |
| --- | --- |
| `docs/research/imerso-workflow-matrix.md` | REA observations, confidence, gaps and selected first-milestone behavior |
| `docs/research/thatopen-model-pipeline.md` | Verified package/API/worker/coordinate compatibility and fixture results |
| `web/src/model/contracts.ts` | Asset identity, mesh and runtime event contracts |
| `web/src/model/import-model.ts`, `conversion.worker.ts` | That Open import, artifact assembly, cancellation and warnings |
| `web/src/model/runtime.ts`, `analysis-mesh.ts` | Fragments lifecycle, exact placed analysis mesh and selection |
| `web/src/api/contracts.ts`, `development-client.ts` | Asset/job/finding service boundary |
| `web/src/app/App.tsx`, `workspace/*`, `styles.css`, `main.tsx` | React workspace and BIMvsCloud presentation |
| `web/index.html`, `web/vite.config.ts`, `web/tsconfig.json` | React entry/build/proxy/TypeScript configuration |
| `hemyrso/assets.py`, `hemyrso/app.py`, `hemyrso/projects.py` | Development upload/artifact registry and existing job integration |
| `tests/model-pipeline.spec.ts`, `tests/web-workspace.spec.ts`, `tests/test_assets.py` | Real engine/browser contracts and service artifact validation |
| Root package/lock, `requirements.txt`, `start.ps1`, README | Pinned tools, upload dependency if required, launch and migration instructions |

Keep existing `frontend/` operational until the new workspace passes end-to-end checks. Retire duplicated runtime code only in Task 5, after consumers have moved.

## Task 1: Establish the reference workflow and migration baseline

**Consumes:** current application, saved Imerso REA evidence, user architecture direction.

**Produces:** `docs/research/imerso-workflow-matrix.md`; reviewed baseline; branch `feat/thatopen-web-workspace` at execution.

- [x] Inspect `git diff`, `AGENTS.md` and the verification report; identify user-owned changes before the baseline commit.
- [x] Reconcile AGENTS architecture wording with the user's latest direction: That Open converts IFC, native React is the target, analysis services are language-independent. Preserve Rayfin as the backend direction and preserve unrelated instructions.
- [x] Reuse the saved REA product capture. For further evidence, use the installed CLI's actual help/schema and explicitly selected Imerso public tour/demo. Authenticated application evidence requires an available authorized target; mark absent access as a gap, not inferred functionality.
- [x] Write a matrix for upload/project, model/scan navigation, alignment, tolerance/deviation review, finding lifecycle and export. Every row names evidence ID/URL, observed behavior, proposed BIMvsCloud behavior, acceptance check and unknowns. Do not attribute our distance algorithm to Imerso.
- [x] Verify the matrix covers the first milestone, commit only the reviewed baseline and research changes, then create the migration branch. Keep source data untracked and unchanged.

**Check:** `git status --short`, `git log -1 --oneline`, `git branch --show-current`; matrix rows distinguish observations from proposals. Stop baseline preparation if an unrelated user change cannot be safely separated.

## Task 2: Prove the That Open conversion and geometry contract

**Files:** model files and research note listed above; root package/lock; `tests/model-pipeline.spec.ts` and IFC fixtures under `tests/fixtures/`.

**Produces:**

- `importModel(file: File, options: { projectId: string; signal: AbortSignal; onProgress(progress: number): void }): Promise<PreparedModelAssets>`.
- `PreparedModelAssets`: `{kind: 'prepared', manifest: ModelManifest, files: {ifc: Blob, fragments: Blob, mesh: Blob}}`; `ModelManifest` contains the spec's identity, counts, units, transforms and artifact hash inventory. The mesh blob contains the three buffers with byte offsets recorded in the manifest.
- `ModelAssetSet`: `{kind: 'stored', manifest: ModelManifest, artifacts: {ifc: ArtifactRef, fragments: ArtifactRef, mesh: ArtifactRef}}`; `ArtifactRef` is `{artifactId, sha256, byteLength}`. The service streams it through the fixed artifact endpoint.
- `loadModel(assets: PreparedModelAssets | ModelAssetSet, host: HTMLElement): Promise<ModelRuntime>`; prepared assets use their blobs, stored assets fetch artifact IDs through the development client. Application identity is identical in both cases.
- `ModelRuntime`: `select(guid)`, `focus(guid)`, `isolate(guid | null)`, `setClip(z | null)`, `getAnalysisMesh()`, `dispose()`; async operations return promises, and selection events contain project/model version plus GUID.
- `AnalysisMesh`: float64 XYZ positions, uint32 triangle indices, uint32 triangle-element indices and `{guid,type,name}` elements, in fully placed project metres.

- [x] Inspect official package peer dependencies, public geometry-extraction APIs, included worker files and WASM compatibility. Record the exact compatible versions and API calls; lock them. Verify Fragments full-resolution extraction/placements before adopting an extraction path. Never use renderer LOD or raycast meshes as analysis geometry.
- [x] Add failing fixtures for mm units, a rotated/translated occurrence, repeated geometry, large coordinates and known plane distances. Assert bounds/coordinates within 0.001 m, exact GUID association, complete required class coverage and deterministic asset identity for unchanged bytes/settings.
- [x] Run `npm run test:model`; verify failure comes from the absent model adapter, not broken browser setup. Add the npm script with this task.
- [x] Implement conversion and runtime adapters using the verified That Open APIs. Persist Fragments and the analysis mesh from the same import configuration, including coordinate metadata and warnings. If the selected package cannot expose equivalent full-resolution geometry, record the failing fixture and resolve that API gap before Task 3; do not fall back silently to IfcOpenShell as model owner.
- [x] Add cancellation/replacement and dispose tests. Reopen saved Fragments with the importer disabled; verify no IFC reconversion, and verify clipping/isolation/LOD leave analysis buffer hashes unchanged.
- [x] Run `npm run test:model`, then convert the actual workshop IFC. Record timing, required class/GUID coverage, bounds, warnings and artifact sizes. Triangle counts may differ from the old importer; investigate missing geometry rather than demanding identical tessellation.
- [x] Review the model/mesh/coordinate contract and commit this deliverable before dependent service/UI work.

## Task 3: Persist uploaded model/scan artifacts and connect analysis

**Files:** `hemyrso/assets.py`, `app.py`, `projects.py`, `tests/test_assets.py`, `tests/test_service.py`; `web/src/api/contracts.ts`, `development-client.ts`.

**Consumes:** Task 2 asset and mesh contracts. Existing alignment/comparison/finding behavior remains the acceptance baseline.

**Produces:**

- `POST /api/workspaces` body `{name}`: creates an empty upload workspace and returns `{projectId, status: 'awaiting-assets'}`. `GET /api/workspaces` returns summaries; `POST /api/workspaces/{projectId}/open` restores it. Existing local-path project routes remain available only for legacy clients.
- `POST /api/model-assets`: staged multipart `projectId`, IFC, `.frag`, mesh and manifest from `PreparedModelAssets`; returns validated `ModelAssetSet` with server artifact IDs. Project readiness requires both validated model and decoded scan assets; either upload order is supported.
- `POST /api/scan-assets`: streamed multipart `projectId` and E57 upload; returns `{scanVersionId, sourceSha256, job}` after staging; decoding remains asynchronous.
- `GET /api/assets/{artifactId}`: streams a validated artifact of the active project; supports browser reload. No client-supplied filesystem path.
- `ProjectClient`: `createProject(name)`, `listProjects()`, `uploadModel(assets, signal)`, `uploadScan(projectId, file, signal)`, `getState()`, `openProject(projectId)`, `deleteProject(projectId)`, `confirmAlignment(revision)`, `compare(request)`, `getResults(runId)`, `saveFinding(finding)`, `exportFindings(includeAll)`; write methods carry expected version/revision to reject stale actions. `uploadModel` returns `ModelAssetSet`; workspace/state results include stored asset descriptors so reopening needs no user file reselection.

- [x] Write failing API tests: empty workspace creation/list/reopen; model-first and scan-first upload readiness; full asset roundtrip; NaN vertices; out-of-range indices; buffer/count/hash mismatch; duplicate/missing GUID identity; forbidden paths; oversized/aborted upload; replacement during publication; foreign Origin; missing artifact. Assert no ready manifest is published on failure.
- [x] Run `./.venv/Scripts/python.exe -m pytest tests/test_assets.py -q`; observe the missing endpoint/registry failures.
- [x] Implement staged upload, server-generated IDs, bounded reads, validated manifests and atomic publication. Clean up interrupted staging. Prevent clients from supplying arbitrary paths or reusing another project's artifact IDs. Preserve local Host/Origin rules.
- [x] Connect comparison to the uploaded That Open analysis mesh; attach model/scan versions and artifact hashes to every new run. Keep old manifests readable with explicitly legacy converter provenance; do not rewrite previous findings or results.
- [x] Test known 0/10/40 mm planes through the actual upload-to-comparison API. At 20 mm assert suspect states `[false,false,true]` and absolute distance error below 1 mm. Test retry after a failed job and source/version change rejection.
- [x] Add/verify `ProjectClient` adapter contract tests and run all backend tests. Commit service contracts and implementation after review.

## Task 4: Build the native React review workspace

**Files:** React/Vite files listed above; `web/src/workspace/ModelViewport.tsx`, `ModelInspector.tsx`, `ProjectPanel.tsx`, `AlignmentPanel.tsx`, `ComparisonPanel.tsx`, `FindingsPanel.tsx`, `useWorkspace.ts`; `tests/web-workspace.spec.ts`.

**Consumes:** Tasks 2â€“3 adapters. React receives immutable summaries/events; model buffers and the render loop stay inside the runtime adapter.

**Produces:** a functioning browser upload â†’ model/scan review â†’ comparison â†’ finding/export/reopen workflow.

- [x] Add failing browser assertions for file uploads without path fields, native canvas rather than iframe, preserved BIMvsCloud styles, blocked comparison before confirmation, version/GUID selection linkage, display controls and finding/export persistence.
- [x] Run `npm run test:web`; verify expected missing-workspace failures. Define `dev:web`, `build:web`, `typecheck` and `test:web` scripts with the build setup in this task.
- [x] Implement React/Vite/Tailwind and the workspace components. Use refs/effects for model ownership; generation tokens and abort signals for replacement; one disposal path per mounted runtime. Show upload/conversion/job progress and actionable failures.
- [x] Add StrictMode remount, rapid project switch, stale selection, worker failure and cancelled-upload cases. Assert resource disposal and that old data cannot populate the current project.
- [x] Exercise Model/Scan/Overlay, category colours, focus/isolate/show-all, camera presets, Z clipping and F-to-fit outside editable controls. Assert clipping affects visible picks, not measurements or denominator.
- [x] Serve Vite development requests through a same-origin API proxy; production build stays same-origin. Test the production build under the actual CSP. Retain `frame-ancestors 'none'` because native mounting does not require iframe permission.
- [x] Run `npm run typecheck`, `npm run build:web`, `npm run test:web` and `npm run test:model`; review and commit the working workspace.

## Task 5: Validate, switch the launcher and deliver the milestone

**Files:** `start.ps1`, README, build scripts, `tests/web-workspace.spec.ts`, `docs/verification/2026-10-20-thatopen-web-workspace.md`; legacy frontend only where retiring a replaced consumer is necessary.

**Consumes:** complete native workspace and versioned analysis pipeline.

- [x] Extend the browser test before switching the default launcher: upload actual workshop IFC/E57, convert, load, confirm alignment, compare at 20 mm with a 5,000-point cap, select a sample, query its GUID properties, save/review/export and reopen. Verify browser upload and reload, not server filesystem shortcuts.
- [x] Verify all new runs record That Open-derived mesh provenance. Confirm exported GUID/model version matches the selected measured surface. Reopen with conversion disabled to prove cached Fragments are used. Confirm legacy findings still display their original run provenance.
- [x] Switch `start.ps1` to build/serve the native workspace; preserve one documented legacy fallback until migration acceptance. Remove redundant property parsing only after all consumers use the new runtime.
- [x] Run `./.venv/Scripts/python.exe -m pytest -q`, `npm run typecheck`, `npm run build:web`, `npm run test:model`, `npm run test:web`, and retained legacy checks until fallback retirement. Run `git diff --check`.
- [x] Inspect desktop/mobile screenshots and the actual production server workflow. Record import/reload/compare timing, artifacts, memory observations, class warnings and source hashes. Mark/dismiss test findings; return alignment to unconfirmed.
- [x] Request independent whole-branch review, fix material findings and rerun affected checks. Commit the milestone with evidence and migration instructions. Do not merge, deploy or publish as part of this plan without a separate request.

## Subsequent plan: hosted application services

After the native model/workflow milestone, verify actual Rayfin documentation, SDK/generated schemas, tenant and deployment resources. Prepare a separate plan for Entra sign-in, per-project authorization, OneLake/object storage, resumable large uploads and durable analysis jobs. Replace `ProjectClient`'s development adapter with verified generated hooks; do not invent `useFindings()`/`useProject()` contracts from their example names. Authorize asset downloads and every job/findings operation, test cross-user/project denial, then run a hosted acceptance workflow. The existing local API must not simply be rebound publicly.

## Self-review and completion criteria

Every first-milestone requirement maps to Tasks 1â€“5; hosted operations are explicitly separate. The five review-focus cases have owning tests. Model identities, asset contracts and runtime methods are shared between tasks. A successful milestone requires the real workshop browser workflow and That Open geometry provenance, not a React shell around the existing mesh generator.

Implementation begins after review of this plan and its companion design. No code migration, dependency installation, commit or branch switch is part of the planning-only request.
