# BIMvsCloud implementation contracts

## Geometry module

`load_ifc(path: str, progress=None) -> dict`: `vertices` float64 Nx3, `faces` int64 Mx3, `triangle_elements` int64 M (indexes into elements), `elements` list of `{guid, type, name}`, `bounds` [[min],[max]], `warnings` list. Coordinates in metres including IFC placements. Report unsupported elements.

`load_e57(path: str, progress=None, voxel_m=0.02, max_points=250000) -> dict`: `points` float64 Nx3 in the E57 common frame, `bounds`, `stations` list `{index, declared, valid}`, `declared_count`, `valid_count`, `excluded_count`, `sample_count`, `voxel_m`, `max_points`, `warnings`. Decode every station; apply its pose once. Deterministically voxel sample and cap retained points, reporting that this analysis sample is bounded. Finite valid points only. Full source remains untouched.

`transform_points(points, matrix) -> ndarray`: 4x4 column-vector rigid transform, row arrays implemented consistently.

`solve_alignment(source_points, target_points) -> dict`: returns `{matrix: list[4][4], residuals_mm: list, rms_mm: float}`. At least three non-collinear corresponding pairs. Matrix transforms cloud common frame to IFC world frame; reject degenerate/nonfinite input.

`compare(vertices, faces, triangle_elements, points, matrix, bounds=None, tolerance_mm=20.0, voxel_mm=20.0, max_points=100000, progress=None) -> dict`: transform cloud to model coordinates; spatially filter and deterministic sample in that frame; return JSON-ready `points`, `distances_mm`, `element_indices`, `suspect` parallel arrays, `sample_count`, `tolerance_mm`, `voxel_mm`, `max_points`, `bounds`, `warnings`, `duration_s`. Measure unsigned exact point-to-triangle distance in bounded batches. Raise readable ValueError for empty geometry/region or invalid settings.

Progress callback accepts one string describing the actual current stage.

## Service endpoints

All endpoints same origin; errors use `{detail: string}`. The service selects one project at a time. All writes reject a second active processing job. Job state is `{status: idle|running|ready|failed|interrupted, stage: string, error: string|null}`.

- `GET /api/state`: `{project: null|{id,name,status,output_dir,ifc_path,e57_path,model_summary,scan_summary,alignment,runs,active_run,findings}, job, defaults:{ifc_path,e57_path,output_dir}}`. Project `status` describes imported geometry readiness independently of comparison job status; ready geometry remains available during a running or failed comparison. Alignment `{matrix,confirmed,revision,residuals_mm,rms_mm}`. `runs` list run summaries. `active_run` null or run ID. All summaries JSON-safe; no bulk arrays.
- `POST /api/project` body `{ifc_path,e57_path,output_dir}`: create/import selected sources in background, return `{job}`. Paths local absolute or relative to repo root. Default paths provided by state.
- `POST /api/project/open` body `{output_dir}`: restore existing manifest and verify source identity. Return state-compatible `{project,job}`. Reject stale cached geometry/results with readable error and mark invalid.
- `GET /api/geometry`: `{model:{vertices,faces,triangle_elements,elements,bounds},scan:{points,bounds,sample_count,valid_count,declared_count,stations,voxel_m,max_points},alignment}`. Array data in project metres; scan points in common scan frame, transform still applied by viewer. Limit scan preview to 100000 points, deterministically selected. Include `preview_count` and `preview_sampled` in scan.
- `POST /api/alignment` body `{source_points: number[][],target_points:number[][]}`: solve and persist. Return alignment. Invalidate active comparison but preserve historical runs.
- `DELETE /api/alignment`: reset to identity/unconfirmed, return alignment; invalidate active run.
- `POST /api/alignment/confirm`: confirm current transform, return alignment.
- `POST /api/compare` body `{bounds:null|number[2][3],tolerance_mm:20,voxel_mm:20,max_points:100000}`: require ready geometry and confirmed alignment; run in background, return `{job}`.
- `GET /api/results`: active run data `{id,points,distances_mm,element_indices,suspect,sample_count,tolerance_mm,voxel_mm,max_points,bounds,warnings,duration_s,alignment_revision}`. Points already in model frame. 409 if no active valid results.
- `POST /api/findings` body `{sample_index:int,state:unreviewed|confirmed|dismissed,notes:string}`: creates against active run. Return finding `{id,run_id,sample_index,guid,element_type,location,distance_mm,tolerance_mm,state,notes,created_at}`.
- `PATCH /api/findings/{id}` body `{state,notes}`: update review fields; return finding. Keep existing run provenance immutable.
- `GET /api/export.csv?include_all=false`: CSV of confirmed findings by default, optionally all. Include units in column names. Normal attachment response.

Display historical findings with their run IDs. Active result overlays always correspond to the active run and current alignment. API validators reject nonfinite data and arbitrary out-of-project artifact references. No generic filesystem-serving endpoint.
