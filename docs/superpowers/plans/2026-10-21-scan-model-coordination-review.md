# Scan–Model Coordination Review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add Navisworks-style coordination review for aligned, model-only, and scan-only evidence while preserving exact run and geometry provenance.

**Architecture:** Extend the comparison result contract with model-surface evidence and deterministic grouped issues. Keep analysis in the worker/job boundary and keep React rendering driven by immutable run data plus mutable review edits. Reuse the existing model triangles, IFC GUID identity, persisted Fragments, alignment revision, and local adapter; leave hosted Rayfin integration for a later adapter.

**Tech Stack:** Python/FastAPI local adapter, NumPy geometry, React/Vite/Tailwind workspace, Three.js/That Open viewer, TypeScript/tsx tests, existing CSV export.

**Spec:** `docs/superpowers/specs/2026-10-21-scan-model-coordination-design.md`

## Global Constraints

- Compare sampled points against exact model triangles; do not use nearest vertices.
- Preserve model-version, scan-version, GUID, alignment-revision, run, and coordinate provenance.
- Results are bounded-sample candidates and must not claim coverage, progress, or survey certification.
- Display clipping, isolation, LOD, and camera state must not change stored measurements.
- A stale model, scan, alignment, or run write must be rejected.
- Existing legacy projects, findings, exports, and reopen behavior remain compatible.

## Review Focus

- Model-only surfaces outside the selected region must not be reported as missing; test region-boundary classification.
- Occluded or sparse scans must be labelled as candidate evidence; test explanatory warnings and persisted settings.
- Empty and all-aligned runs must publish zero issue groups without failing; test both cases.
- Historical issue selection after a new active run must preserve provenance and avoid active-overlay confusion; test reopen and run switching.
- Cancellation, stale writes, and partial analysis must not publish incomplete issues; test lifecycle races.

---

### Task 1: Define and persist coordination issue contracts

**Files:**
- Modify: `hemyrso/assets.py` (project/run persistence and review mutation)
- Modify: `hemyrso/app.py` (request/response models and issue routes)
- Modify: existing shared model/types files discovered by the implementation agent
- Test: `tests/` backend persistence and API tests

**Interfaces:**
- Produces `CoordinationIssue` records with the exact fields in the spec.
- Produces `PATCH /api/coordination-issues/{issue_id}` with expected run/project revision checks.
- Keeps legacy `/api/findings` behavior intact.

- [ ] Write failing tests for issue serialization, run provenance, review-state/reason updates, stale writes, and reopen persistence.
- [ ] Run the focused backend tests and verify failure on missing issue contract/routes.
- [ ] Implement schema validation, persistence, version checks, and backward-compatible project loading.
- [ ] Run focused backend tests and verify all pass.
- [ ] Commit `feat: persist scan-model coordination issues`.

### Task 2: Add model-surface and scan-cluster analysis

**Files:**
- Modify: the existing comparison/geometry module identified from `hemyrso/assets.py` and its imported analysis code
- Create or modify: focused geometry test module under `tests/`

**Interfaces:**
- Consumes retained scan points, exact model vertices/faces/triangle GUID attribution, confirmed alignment, region, tolerance, scan sampling, patch spacing, and coverage radius.
- Produces immutable scan measurements, model-surface measurements, grouped `CoordinationIssue[]`, warnings, and deterministic analysis settings.

- [ ] Write failing synthetic-fixture tests for aligned, model-only, scan-only, mixed, empty, region-boundary, and deterministic grouping cases.
- [ ] Run focused geometry tests and verify the new classifications fail before implementation.
- [ ] Implement model patch sampling, scan-to-model grouping, model-to-scan coverage checks, classification, statistics, and candidate warnings using exact triangles.
- [ ] Add cancellation checks at bounded batch intervals and ensure failed/cancelled work cannot publish a ready run.
- [ ] Run focused geometry tests plus existing model/heat-map suites.
- [ ] Commit `feat: classify scan-model coordination evidence`.

### Task 3: Expose comparison settings and issue results through the service

**Files:**
- Modify: `hemyrso/app.py`
- Modify: `hemyrso/assets.py`
- Test: `tests/` comparison lifecycle/API tests

**Interfaces:**
- Extends comparison requests with model patch spacing and coverage radius, retaining existing tolerance and region fields.
- Returns issue summaries, evidence counts, warnings, and immutable run identity from comparison/reopen state.

- [ ] Write failing tests for new settings validation, empty/all-aligned responses, historical runs, cancellation, and stale comparison requests.
- [ ] Implement request validation, response shaping, and lifecycle handling.
- [ ] Run backend API and lifecycle tests.
- [ ] Commit `feat: expose coordination comparison results`.

### Task 4: Build category lists and viewport selection in the React workspace

**Files:**
- Modify: `web/src/` workspace state, API client, and viewport selection components
- Modify: relevant `web/` styles/components following existing patterns
- Test: `tests/web-workspace.spec.ts` or focused browser test module

**Interfaces:**
- Consumes service issue summaries and full issue evidence.
- Produces category tabs, counts, issue selection, viewport focus/highlighting, IFC GUID inspection, and historical-run messaging.

- [ ] Write failing browser tests for the three categories, element-level rows, issue focus, model-only/scan-only explanatory copy, and historical selection.
- [ ] Implement API state and category filtering without coupling the Three.js render loop to React re-render frequency.
- [ ] Implement viewport focus for model surfaces, scan clusters, and combined evidence.
- [ ] Run focused browser tests and inspect desktop/responsive layouts.
- [ ] Commit `feat: add coordination review lists and focus`.

### Task 5: Add shared review controls and export fields

**Files:**
- Modify: React issue detail/review components
- Modify: `hemyrso/app.py` CSV export
- Modify: existing frontend export helpers if present
- Test: browser review/export tests and backend CSV tests

**Interfaces:**
- Consumes `CoordinationIssue` and expected active-run identity.
- Produces review-state/reason/notes mutations and CSV rows with all spec fields.

- [ ] Write failing tests for every review state, reason persistence, stale edits, approved-only export, include-all export, formula escaping, and legacy findings.
- [ ] Implement controls and export mapping.
- [ ] Run backend and browser review/export tests.
- [ ] Commit `feat: review and export coordination issues`.

### Task 6: Reopen, compatibility, and full verification

**Files:**
- Modify: `README.md` and relevant user-facing documentation
- Test: existing `tests/model-pipeline.spec.ts`, `tests/heatmap.spec.ts`, `tests/web-workspace.spec.ts`, and full applicable test commands

- [ ] Add documentation for evidence limits, classifications, statuses, reasons, and settings.
- [ ] Run `npm run typecheck`.
- [ ] Run `npm run test:model`, `npm run test:heatmap`, `npm run test:web`, and the backend test suite.
- [ ] Reopen a persisted project and verify issue provenance, review decisions, and export after restart.
- [ ] Commit `docs: document scan-model coordination review`.

## Self-review checklist

- The spec’s three classifications, review lifecycle, evidence rules, persistence, UI, export, failure behavior, and acceptance criteria are covered by Tasks 1–6.
- Every new interface name appears consistently across tasks.
- Tests cover empty, boundary, sparse/occluded, historical, stale, and cancelled states.
- The implementation remains split into contracts, geometry, service, UI, review/export, and verification units.
