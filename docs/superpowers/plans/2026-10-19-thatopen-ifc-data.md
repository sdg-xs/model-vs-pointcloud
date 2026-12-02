# That Open IFC data extension implementation plan

> **For agentic workers:** Use superpowers:subagent-driven-development for this scoped extension, followed by integration into the local MVP. User selected IFC properties and model navigation during implementation.

**Goal:** Add local IFC properties and navigation through That Open's web-ifc API while preserving the verified scan review workflow.

**Architecture:** A module worker owns one web-ifc model and receives selected GUID queries. A fixed same-origin API returns the active validated IFC. Existing Three.js geometry remains authoritative for display coordinates and Python geometry remains authoritative for measured results.

**Tech stack:** Existing dependencies plus one pinned That Open `web-ifc` browser package. Bundle worker and WASM locally. No Components/Fragments migration, external services, or UI framework.

**Spec:** Approved IFC data extension in `docs/superpowers/specs/2026-10-19-hemyrso-mvp-design.md`.

## Global constraints

- Current BIMvsCloud design template and Poppins assets remain authoritative.
- Keep all runtime requests local. Use script-src self with narrowly scoped wasm-unsafe-eval if required, never broad unsafe-eval.
- Persist IFC GlobalIds as identities. Do not replace them with parser-local Express IDs.
- Retain source immutability, E57 station transforms, explicit alignment gate, triangle distances, findings provenance, export, and project persistence.
- No automated model switches. Subagents inherit the current active model; Astra requires explicit user approval.

## Review focus

1. A prior project worker response cannot populate the newly selected project's tree/properties.
2. Selection through viewport, tree, and measured finding resolves the same GlobalId.
3. Worker or WASM failure cannot break existing comparison and finding review.
4. The IFC endpoint cannot serve an arbitrary path or stale source.
5. Non-geometry spatial containers can show properties without corrupting focus or selection.

### Task 1: Local IFC worker and BIMvsCloud property navigation

**Own:** `frontend/`, root package/lock, `hemyrso/app.py`, `tests/test_service.py`, `tests/ui-smoke.mjs`, `tests/ifc-data-smoke.mjs`, README IFC section. Modify existing files only for this extension and review fixes.

**Research:** `docs/research/thatopen-ifc-data.md` contains independently checked primary docs and installed-source API advice. Check the pinned package's real API rather than relying on old tutorials.

**Interfaces:** Add `GET /api/ifc` returning the active validated IFC bytes, with existing local Host/Origin rules and no user path argument. A worker wrapper exposes `load(projectIdentity)`, `properties(guid)`, `dispose()` and navigation data. Results must carry a generation/request token so stale responses are ignored. Internal names may follow existing app structure.

- [ ] Write and observe failing endpoint tests for no ready project, active IFC byte identity, foreign Origin, and stale source. Add a real-browser property smoke against a controlled IFC fixture or workshop IFC, verifying local worker/WASM requests and a known GUID roundtrip.
- [ ] Implement local source route, pinned package, build asset copies, module worker and lifecycle. Open IFC once per project identity, close model and terminate worker on replacement. Surface parser errors separately from scan operations.
- [ ] Add searchable BIMvsCloud-styled spatial tree/element navigation and attributes/property-set/material/type inspector. Highlight/focus rendered elements by exact GUID; preserve original triangle/sample mapping. Selecting an element or a finding queries that GUID. Unknown/absent properties show honest empty states.
- [ ] Apply the inspected workshop reference workflow from `docs/research/workshop-reference-workflow.md`: Overlay/Scan/Model presets, category colouring, focus/isolate/show-all, isometric/top/interior camera presets, upper Z clipping in project metres, F-to-fit outside editable controls. Clip physical geometry and picking consistently. Preserve all measured arrays and their scope when changing display controls. Show selected-element sampled proximity counts/ratio with an explicit sampled label, without reusing reference metrics.
- [ ] Extend existing smoke to exercise tree/viewport linkage and properties without removing prior comparison/review assertions. Run all backend tests, `npm --cache .hemyrso/npm-cache run build`, `npm --cache .hemyrso/npm-cache run test:ui`, and new `test:ifc` script.
- [ ] Test display modes, clipping, category/isolation and focus without altering the active comparison ID or sample count. Verify F does not intercept editing and clipped geometry cannot be selected.
- [ ] Read and inspect an actual workshop element through web-ifc and match it to the Python mapping. Re-check active comparison, finding and CSV retain GUID identity. Record source hashes unchanged.
- [ ] Commit only owned files. Write full report `.superpowers/sdd/thatopen/task-1-report.md` and hand off to independent review. Controller owns final real-browser integration and launcher test.

## Execution

Complete the existing interface baseline review first. Execute this extension as one focused task, then review its diff and run whole-MVP integration. Work on `feat/local-deviation-mvp` in the existing checkout; retain the completed MVP commits as the review base.
