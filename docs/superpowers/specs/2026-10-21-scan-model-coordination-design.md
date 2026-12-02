# Scan–Model Coordination Review Design

## Goal

Extend the existing scan-versus-IFC comparison into a Navisworks-inspired coordination review. A comparison run must distinguish aligned evidence, model geometry without nearby scan evidence, and scan evidence without nearby model geometry. Each result must remain linked to the exact model version, scan version, alignment revision, comparison run, IFC identity, and measured geometry.

## Scope

This milestone covers local development storage and the existing React/Vite workspace. It adds reviewable coordination issues, model-surface coverage analysis, grouping, status/reason fields, three result views, and export fields. Rayfin, Entra ID, OneLake, and hosted workers remain follow-on adapters.

## Definitions

- **Aligned:** scan samples are within the run tolerance of an attributed model surface.
- **Model only:** a sampled model surface has insufficient nearby scan evidence under the run's coverage rule. This is a candidate for not installed, design change, occlusion, or insufficient scan coverage; it is not proof of absence.
- **Scan only:** a grouped scan sample cluster has no sufficiently close model surface. This is a candidate for unmodelled installation, design deviation, temporary object, or scan noise.
- **Classification:** immutable evidence category produced by analysis.
- **Review state:** mutable human workflow state: `new`, `active`, `reviewed`, `approved`, or `rejected`.
- **Reason:** optional controlled value explaining the review decision, independent of review state.

## Evidence rules

1. Existing scan-to-triangle distances remain the source for scan-side evidence.
2. Model-only evidence is produced by sampling model triangle patches and searching the retained, aligned scan analysis sample within a configurable coverage radius.
3. Scan-only evidence is produced by grouping scan samples whose nearest model-surface distance exceeds the run tolerance.
4. Results are bounded-sample evidence. They must be labelled as candidates and must not claim complete coverage, construction progress, or survey certification.
5. Analysis uses exact model triangles and preserves model GUID attribution where available. Display clipping, isolation, LOD, and camera state must not alter stored results.
6. Adjacent evidence is grouped into issues using deterministic spatial and identity rules. The underlying sample/patch evidence remains available when an issue is opened.

## Data contract

Each immutable comparison run stores its settings and two evidence collections: scan measurements and model surface measurements. It also stores grouped coordination issues.

```text
CoordinationIssue {
  id: string
  run_id: string
  classification: "aligned" | "model_only" | "scan_only"
  review_state: "new" | "active" | "reviewed" | "approved" | "rejected"
  reason: string | null
  notes: string
  guid: string | null
  element_type: string | null
  model_version_id: string
  scan_version_id: string
  alignment_revision: number
  evidence_count: number
  location: [number, number, number]
  bounds: [[number, number, number], [number, number, number]]
  distance_min_mm: number | null
  distance_max_mm: number | null
  distance_mean_mm: number | null
  created_at: string
}
```

Review edits preserve `run_id` and all provenance. New findings/issues must verify the active run identity and reject stale writes.

## User workflow

1. Upload or reopen the IFC and E57 assets.
2. Establish and explicitly confirm alignment.
3. Run comparison with tolerance, region, scan sampling, model-patch spacing, and coverage radius.
4. Show a summary with counts for aligned, model-only, and scan-only issues.
5. Review each category in a list. Element-level summaries are the default row; opening a row exposes sample/patch evidence.
6. Select an issue to focus the viewport, highlight its evidence, and inspect IFC properties when a GUID exists.
7. Set review state, reason, and notes. Approved and rejected decisions remain attached to the immutable run.
8. Export approved issues by default, with an option to include all review states and classifications.

## UI requirements

- Add category filters/tabs for **Aligned**, **Model not observed**, and **Scan not modeled**.
- Display counts by classification and review state.
- Use shared state and reason controls across all categories.
- Preserve historical issue selection after reopening; if its run is not active, show provenance and do not pretend its evidence is part of the active overlay.
- Viewport selection must focus the relevant model surface, scan cluster, or both where available.
- Include explicit explanatory copy that model-only and scan-only results are candidates affected by occlusion, clutter, scan density, and unobserved surfaces.

## Export

CSV export adds classification, review state, reason, issue ID, evidence count, distance statistics, run ID, alignment revision, model version ID, scan version ID, GUID, element type, location, and notes. Existing finding exports remain readable for legacy projects.

## Failure and lifecycle behavior

- A failed or cancelled comparison must not publish partial issues as a ready run.
- Changing model, scan, or alignment invalidates the active comparison while preserving historical runs and their review decisions.
- Reopening validates source and derived artifact hashes before restoring results.
- Empty evidence collections are valid and produce zero issues with an explanatory summary.
- A model surface with no scan evidence must remain distinguishable from a surface outside the selected comparison region.

## Acceptance criteria

- A synthetic fixture produces all three classifications deterministically.
- Model-only and scan-only issues can be focused and reviewed from the browser.
- Review state, reason, notes, and provenance survive restart and reopen.
- Export includes the new fields and preserves legacy export behavior.
- Existing alignment, comparison, heat-map, finding, cancellation, stale-write, and reopen tests continue to pass.

