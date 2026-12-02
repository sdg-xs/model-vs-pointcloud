# BIMvsCloud local MVP implementation plan

> **For agentic workers:** Use superpowers:subagent-driven-development task by task. The user explicitly requested implementation on 2026-10-19. Execute in this checkout on branch `feat/local-deviation-mvp`.

**Goal:** Load the workshop IFC and E57 locally, align them, inspect measured deviations, and persist and export reviewed findings.

**Architecture:** Python 3.11 owns geometry and a loopback HTTP service. A vanilla JavaScript interface uses locally bundled Three.js. NumPy arrays and a JSON manifest persist in a user-selected local output directory. One background job processes data at a time.

**Tech stack:** Python 3.11, IfcOpenShell, pye57, NumPy, SciPy, trimesh with rtree, FastAPI, uvicorn, vanilla JavaScript, Three.js, esbuild. Pin installed versions in requirements.txt and package-lock.json. Use pytest and browser automation for verification.

**Spec:** `docs/superpowers/specs/2026-10-19-hemyrso-mvp-design.md`.

## Global constraints

- Use `workshop-scan-bim-viewer/workshop.ifc` and `workshop-scan-bim-viewer/workshop.e57`. Source files remain unchanged and untracked.
- Process and store project data locally. Bind to loopback and reject foreign browser origins and Host headers.
- Metres are the shared coordinate unit. Apply station poses exactly once.
- Compare points to model triangle surfaces. A distance to a vertex is insufficient.
- Require explicit alignment confirmation. The provisional default tolerance is 20 mm.
- Unsupported or unobserved areas stay unassessed. Distance outliers are suspected deviations, not missing-element detection.
- Persist run provenance and sample coordinates, confirmed findings, dismissals, and notes. Invalidate stale data.
- Subagents inherit the active model. Never select Astra or any other model without explicit user approval. Workers do not spawn subagents.

## Review focus

1. A multi-station scan must receive each pose once, including a test with nonzero translation.
2. Large source coordinates must not corrupt viewer coordinates or the alignment fit.
3. Empty regions, invalid points, degenerate alignment, and unsupported geometry must produce actionable errors.
4. Reopening after source changes or interrupted jobs must not expose stale results.
5. Untrusted Origin, Host, artifact paths, and CSV notes must not escape local application boundaries.

## Shared contracts

Use `docs/superpowers/plans/hemyrso-api-contract.md` as the authoritative boundary between tasks. Python worker functions may use NumPy internally. HTTP payloads contain JSON primitives. Error responses include readable `detail` text. The interface must show sampling limits and job state.

### Task 1: Geometry import and measured comparison

**Own:** `hemyrso/__init__.py`, `hemyrso/geometry.py`, `tests/test_geometry.py`, `requirements.txt`.

**Produce:** functions and array contracts in the API contract document. Use pye57's actual runtime implementation to verify transformation semantics. Prefer read_scan with transform enabled and don't apply its pose again. IFC conversion uses world coordinates and metres. Triangle identifiers map to elements. Preview and analysis sampling are deterministic with reported settings.

- [ ] Write behavioural tests for known rigid transform, collinear rejection, metre units, exact point-to-triangle distances at 0/10/40 mm, empty input, and a station pose applied once. Watch them fail before implementation.
- [ ] Implement the functions. Bound comparison memory by batching and a visible maximum sample count.
- [ ] Run `.venv/Scripts/python.exe -m pytest tests/test_geometry.py -q` and verify passing.
- [ ] Import both actual workshop inputs, report geometry count, decoded scan counts, extents, warnings, and sampling. Save scratch artifacts under `.hemyrso/inspection` if useful.
- [ ] Commit only owned files. Write report to `.superpowers/sdd/hemyrso/task-1-report.md` with test evidence and limitations.

### Task 2: Local project service, persistence, and API

**Own:** `hemyrso/app.py`, `hemyrso/projects.py`, `tests/test_service.py`, `start.ps1`, `README.md`.

**Consume:** Task 1 geometry functions. **Produce:** the HTTP contract and start command.

- [ ] Write failing tests with tiny controlled arrays and injected import functions for job lifecycle, save/reopen, stale-source invalidation, alignment confirmation, immutable runs, findings, CSV quoting and formula protection, invalid paths and foreign Origin/Host. No need to decode the real E57 per test.
- [ ] Implement project manifests, atomic writes, a project file lock, one active background job, and processing-stage reporting. Keep the HTTP request loop responsive. Reopen interrupted imports as interrupted rather than ready.
- [ ] Implement API, local static serving, and user-facing errors. Metadata references must resolve only within selected output directory. Loopback read/write APIs must reject cross-origin writes.
- [ ] Implement `start.ps1` to set cwd, verify the virtual environment and frontend build, and run uvicorn on 127.0.0.1:8765. Document setup, use, provisional interpretation and data limits.
- [ ] Run `.venv/Scripts/python.exe -m pytest tests/test_service.py -q` and verify passing.
- [ ] Commit only owned files; write `.superpowers/sdd/hemyrso/task-2-report.md`.

### Task 3: Local 3D review interface

**Own:** `frontend/`, `package.json`, `package-lock.json`, `tests/ui-smoke.mjs`.

**Consume:** HTTP contract. **Produce:** `frontend/dist` via `npm run build`.

- [ ] Use the frontend-design skill and `C:/Users/StevenGomba/Downloads/Hemy-Solutions-Design-System-Corrected.html` as the authoritative visual template. User override replaces the earlier industrial/amber direction. Apply the template's navy, neutral canvas, white cards, typography, radii, spacing and component conventions. Bundle its font assets locally. Make the desktop workspace practical and responsive with accessible controls and visible focus.
- [ ] Add a browser smoke script that asserts real import controls, disabled comparison before confirmation, region controls, job feedback, and reviewed finding controls. Observe an expected failure against the missing interface before implementation.
- [ ] Implement Three.js orbit/pan/zoom, model and cloud visibility, fit, element picking, model/cloud point picking for paired alignment, reset/solve/confirm alignment, numeric bounding region inputs, sampled comparison colours, sample selection and review, findings list, notes, CSV download, local project create/reopen, errors and polling.
- [ ] Use a renderer-only origin offset where needed and preserve project coordinates. Dispose old graphics on reload. Selecting comparison points must use measured samples and the accepted transform.
- [ ] Run `npm run build` and browser smoke. Browser automation may be supplied by the controller if the runtime requires a connected session. Ensure no runtime CDN use.
- [ ] Commit only owned files and write `.superpowers/sdd/hemyrso/task-3-report.md`.

### Task 4: Integration and final verification

**Own:** integration corrections and `docs/verification/2026-10-19-mvp.md`.

- [ ] Run all backend tests and frontend build.
- [ ] Start the actual service and drive import of the real workshop data, view geometry, confirm alignment explicitly for a provisional comparison, compare a region, create/review a finding, export CSV, and reopen the project. Record actual outcomes and limitations. Reset or label development findings to avoid presenting them as verified site defects.
- [ ] Review the complete diff for spec compliance and code quality with a fresh reviewer. Route fixes to implementers and review the fix diffs.
- [ ] Record measured counts and relevant resource/runtime limits without claiming scanner accuracy. Include a clear launch command and limitations in delivery.

## Execution decisions

The user has requested subagent-driven development and now explicitly requested implementation. Treat that as authorization to execute this written plan without another confirmation loop. Work on the feature branch in this new checkout to keep the supplied data in place. No extra worktree is required for this initial repository.
