# Scan-to-model distance map: implementation workflow

**Decision:** Keep BIMvsCloud's overall interface, replace the right-hand model element browser with a **Distance map** controls panel, and make CloudCompare's **CCCoreLib cloud-to-mesh (C2M) engine** the runtime measurement authority. Wrap the upstream engine in a small native worker; do not copy its implementation into BIMvsCloud's Python geometry module. BIMvsCloud's current kernel is a migration cross-check only and is removed from the production comparison path after parity is established. The compared entity is the **scan point cloud** and the reference entity is the **IFC triangle mesh**. The resulting scalar field belongs to scan points; it is not distance to the nearest model vertex or colour baked into the Gaussian splat.

The right-hand workspace, revision-checked scan manipulation and development CCCoreLib worker are implemented. New comparison jobs use the worker without a Python fallback; historical Python-engine runs remain readable. Synthetic fixture validation has passed. A representative independently aligned CloudCompare comparison and distribution-license approval remain outstanding.

## Current workspace integration notes

- The Model library now accepts IFC and `.frag` sources. Both provide a stored analysis mesh and triangle-to-element mapping; a `.frag` has no IFC source artifact and its conversion precision and class coverage are determined by its producer. Preserve the active model version and its existing provenance for either source.
- The native workspace loads scan preview points via `/api/geometry?include_model=false`, avoiding serialization of the complete model mesh. Keep this lightweight preview path separate from worker measurement inputs; do not reintroduce a full-mesh JSON response for viewer initialization. The legacy `/api/geometry` response remains available to the historical frontend.
- IFC, `.frag` and PLY uploads currently have no configured size cap. Browser memory, disk and the existing bounded PLY analysis sample still constrain practical sizes. Do not silently truncate or change the scan sampling contract during the engine switch.
- Existing runs use the Python engine and retain historical findings. Keep them readable with their original provenance; new native results need an explicit engine identity. Update consumers that currently assume every result has a valid `element_indices` entry so unresolved attribution remains reviewable without inventing a GUID.
- Preserve the existing alignment confirmation and add move/rotate controls for the selected scan. Manipulation must update the scan-to-project alignment, invalidate confirmation and the active overlay, preserve historical runs, and require explicit reconfirmation before comparison.
- Move the current lower viewer controls into the right-hand workspace, including alignment and review as well as comparison and heat-map controls. Keep the viewport adaptable to the available screen height; do not duplicate the controls below it.

## What the reviewer does

| Existing control | Action | Result or stop condition |
|---|---|---|
| Project / Model / Point Cloud | Open the project and activate one model and one scan. | The stored model analysis triangles are the reference; the decoded PLY centres are the compared data. An upload being present or visible is not sufficient: both active assets must be ready. |
| Overlay / Alignment | Check that matching features coincide in plan and elevation. Use corresponding points if needed, then confirm. | A PLY header offset is a proposal, not confirmation. Apply the accepted scan-to-project transform once. Never infer alignment from the filename or automatically register during comparison. |
| Distance map, right panel | Confirm the displayed active pair and alignment; set tolerance, voxel size, point cap and, optionally, a project-space measurement region. Click **Run comparison**. | Freeze the active asset versions, alignment revision and settings. The section box, camera, isolation and visibility are view tools, not measurement filters. |
| Distance map, right panel | Enable the scan-point map and adjust its colour tolerance; inspect the millimetre legend. | Changing the colour tolerance recolours the same values; it must not recompute the run or reclassify saved findings. The separate **BIM → compared scan sample** view is not the same C2M field. |
| Review / selected element / Export CSV | Inspect an outlier against its associated IFC element; confirm or dismiss it and record a note. Export reviewed findings. | Keep the sample, IFC GUID, run and source versions linked. An outlier may be furniture or noise. A surface with no observations is unassessed, not compliant or missing. |

## Proposed right-hand Distance map panel

Replace the current right-hand [Model inspector](../../../web/src/workspace/ModelInspector.tsx) / element tree area, not the viewer or left project controls. Preserve BIMvsCloud's visual style. This is a proposed layout, not an implemented screen:

```text
DISTANCE MAP
Compared    [active Point Cloud name]    Reference   [active Model name]
Alignment   Confirmed / confirmation required

MEASUREMENT
Tolerance (mm)     [20]       Voxel size (mm)   [20]
Point cap          [5000]
[ ] Limit measurement region   [min/max project XYZ if enabled]
[ Run comparison ]
Status / progress / error

RESULTS
[ ] Show distance map
Colour tolerance (mm) [20]    0 ---- 20 ---- 40 ---- >=80 mm
Measured samples, within saved tolerance, suspect samples
Min / mean / max distance and optional histogram
Selected sample: distance, IFC GUID (when available), review / export
```

The compared and reference rows are **read-only**, reflecting assets already chosen under Point Cloud and Model; do not introduce a second independent asset selector. Disable Run and show the reason for missing files, unconfirmed alignment, invalid settings or an active job. Show progress and errors in this panel. The UI's current defaults are 20 mm tolerance, 20 mm voxels and a **5,000** point cap; the geometry API's 100,000-point default is not the panel default. These limits apply to an already bounded import sample, not the full rendered splat count.

**CloudCompare-derived controls for v1:** compared/reference direction, precise computation action, an automatically chosen octree level, progress, per-point scalar map, basic distance statistics and a histogram. The run is explicitly **unsigned**, **robust**, and **uncapped** by maximum search distance; these engine settings are shown as read-only run details, not confusing editable controls. Voxel size, point cap, measurement bounds and tolerance are BIMvsCloud workflow controls, not claims about CloudCompare's C2M dialog. A histogram and min/mean/max are proposed additions, not existing confirmed functionality.

**Defer:** signed distances and flip normals, maximum search distance, manual octree and thread controls, approximate preview, C2C local modelling and 3D split distances. CloudCompare defaults its C2M dialog to signed, but BIMvsCloud deliberately defaults to unsigned for reliable tolerance triage. CloudCompare's optional maximum search distance can clamp values and is incompatible with the closest-point set in the engine; it must not be presented as a harmless display limit. Approximate preview is not a final result.

Avoid duplicate controls: relocate the existing Compare, scan heat-map, Review and Alignment flows into this right panel rather than keeping controls below the viewer or two independent settings forms. Retain the section box, project sidebar and optional model-surface support visualization. The browser tree is replaced as requested, but selecting a model element or finding should still provide its GUID, properties and focus/isolate actions in a compact selected-element detail accessible from the review flow; do not recreate the full browser tree in the new panel. Ensure no GUID is invented for unresolved or ambiguous attribution.

## Measurement and storage contract

1. Use the existing analysis triangle mesh and its triangle-to-element mapping, not display geometry. Feed the **same compared scan points** and reference triangles to the native C2M worker. Keep project-coordinate transforms in double precision. For Gaussian PLY, compare the retained centres, not the rendered footprint; report the count actually passed to the engine.
2. Freeze the active pair, accepted transform revision, bounds and deterministic sample. Transform the compared scan points once into the mesh frame, apply the optional **measurement** bounds and sampling, then pass those points and the reference mesh to C2M. Keep all reference triangles, including those outside the point region.
3. Before converting to CCCoreLib coordinates, subtract the **same recorded local origin** from both model vertices and transformed scan points in double precision. The investigated revision defines `PointCoordinateType` as float even though `ScalarType` is double. Never feed unshifted northings around 6.6 million metres to float coordinates. Convert closest locations back to project coordinates once. Test a translated large-coordinate fixture, and fail explicitly if local extent cannot preserve the required accuracy.
4. Call `CCCoreLib::DistanceComputationTools::computeCloud2MeshDistances` with explicit v1 options: `signedDistances=false`, `useDistanceMap=false` (exact rather than approximate), `maxSearchDist=0` (no distance cutoff), and robust computation enabled. The CloudCompare GUI determines AUTO octree separately; the core C2M function directly uses the supplied `octreeLevel`. The worker must select a validated nonzero level, persist the actual choice, and test speed/memory and numerical parity; do not assume core `0` reproduces the GUI's AUTO. Enable `CPSet` and its scalar field to retain nearest-surface point and triangle index. Verify allocation, per-point order, finite values and valid indices at the adapter boundary. The UI tolerance is applied after the engine returns; use `suspect = distance_mm > run_tolerance_mm`, so equality is within tolerance.
5. Map the C2M closest triangle index to the existing triangle-to-IFC-element mapping, preserving the original triangle order when creating the worker mesh. For equal-distance shared edges or coincident surfaces, the engine-selected closest triangle may not establish unique semantic ownership: flag ambiguity where determinable and never claim uniquely correct attribution without validation. Preserve the distance when attribution is unavailable. Record project XYZ, engine distance, closest triangle/location, attribution/status and sample identity. In the inspected revision the triangle index is stored in the closest-point scalar field as `ScalarType` (double); verify the exact pinned revision and valid representable range before relying on it.
6. Publish one immutable run only after input hashes/versions still match. Persist engine/library version, actual octree level and options, shared local origin and coordinate precision along with transform and revision, region, sampling settings, tolerance, sample count and element lookup. An empty region, invalid mesh, engine failure, changed input or unconfirmed alignment must not publish a successful map. Keep prior run evidence and findings tied to their original inputs.

Run the worker as an isolated backend job, report progress through the existing job status, and surface a failed or missing native engine as an error (never fall back silently to BIMvsCloud's kernel). Approximate preview is not part of v1. Keep signed distances off because normal orientation must not silently affect deviation triage. Do not add a sign selector, new dialog, tab or colour scheme.

### Engine reuse and licensing boundary

Use the upstream **CCCoreLib** C2M API, not CloudCompare's GUI and not copied C++ source pasted into BIMvsCloud. The upstream library README and `LICENSE.txt` identify **LGPL-2.0-or-later**; its CMake files are MIT-licensed. The CloudCompare application repository describes the application as GPL and links GPL-3.0; its inspected comparison-dialog file says GPL-2.0-or-later. Review exact files and versions, not just repository labels. Keep the worker/library boundary explicit, retain required copyright and license notices, and review linked dependencies, modifications, and distribution/relinking obligations before packaging. A separate process is not by itself a legal conclusion. If compliant distribution is not approved, stop before shipping rather than copying GPL application code or silently substituting another engine.

### Upstream research findings (2 December 2026)

* The inspected [CloudCompare application revision](https://github.com/CloudCompare/CloudCompare/tree/4ae45f25db668da301c77ac6456909683d30ff55) references [CCCoreLib revision `38bd1542`](https://github.com/CloudCompare/CCCoreLib/tree/38bd1542efa51db7e1afd93c61102a86210e2f1c) as a Git submodule. This is a research baseline, **not proof** of the revision in the installed 2.14 beta; pin and verify the actual build used for parity.
* The [C2M implementation](https://github.com/CloudCompare/CCCoreLib/blob/38bd1542efa51db7e1afd93c61102a86210e2f1c/src/DistanceComputationTools.cpp) builds an octree over the cloud/mesh bounding box, intersects the mesh with its grid, then computes triangle distances and writes results to the compared cloud scalar field. It stores both closest position and triangle index in CPSet when requested. Its exact path takes the square root of the squared unsigned values at the end.
* The [dialog implementation](https://github.com/CloudCompare/CloudCompare/blob/4ae45f25db668da301c77ac6456909683d30ff55/qCC/ccComparisonDlg.cpp) computes an approximate field for octree-level selection, but only allows the user to accept precise results. Its C2M defaults to signed in the GUI. A worker can use a validated nonzero octree level without copying the GPL dialog's auto-tuning code; a different selection may affect performance and must be parity-tested.
* The [CMake configuration](https://github.com/CloudCompare/CCCoreLib/blob/38bd1542efa51db7e1afd93c61102a86210e2f1c/CMakeLists.txt) requests C++17, offers a shared library, defaults Qt Concurrent on and CGAL/TBB off, and requires nanoflann. A first minimal build can evaluate shared library + CGAL/TBB/Qt Concurrent off for single-threaded C2M; it must actually build and be benchmarked before the dependency or performance claims are finalized. README mentions C++14/Qt5, while this CMake source requests C++17/Qt6 Concurrent: follow the pinned build files, not stale README build guidance.

## Implementation order and definition of done

| Increment | Reuse / work to do | Acceptance check |
|---|---|---|
| 1. Approve engine build and license | Pin CCCoreLib and toolchain versions; build a small native worker using the upstream C2M API and its CPSet output. Record notices and dependent licenses. Keep the current [geometry kernel](../../../hemyrso/geometry.py) only as a temporary test oracle. | Worker reports its engine version/options, rejects malformed or empty inputs, returns one finite unsigned distance and closest-point record per input sample, and fails explicitly when the library is missing. License/relinking review approves the intended distribution before packaging. |
| 2. Establish upstream parity | Add the versioned fixture below to the [geometry tests](../../../tests/test_geometry.py) and run it against the native worker in CI/build validation. Record the CCCoreLib revision, units, exact options and output. | Match CloudCompare's unsigned reference within **0.01 mm** per point. Add exact-tolerance and beyond-triangle-edge cases, plus a shared large-coordinate offset applied exactly once. Prove scan-point ordering, closest triangle index and IFC attribution, including shared edges and ambiguous geometry. |
| 3. Route runs through C2M | Trace [asset activation](../../../hemyrso/assets.py) into [confirmation, comparison and persistence](../../../hemyrso/projects.py). Replace the production call to the Python kernel with the worker; preserve the current alignment gate, immutable inputs, status reporting and run persistence. | With two scans in one disposable project, run A, activate B, and attempt a stale request for A. No stale result or implicit confirmation; earlier findings still identify A. Reopen a valid run and check distances, GUIDs and versions. Worker errors and zero-point regions publish no run. No automatic fallback. |
| 4. Replace the right panel | Move existing [Compare](../../../web/src/workspace/ComparisonPanel.tsx) and scan [heat map](../../../web/src/workspace/HeatmapPanel.tsx) controls into the proposed right-side panel; preserve [Review](../../../web/src/workspace/FindingsPanel.tsx), Alignment, project sidebar and viewer. Keep selected IFC details accessible without restoring the browser tree. | Test disabled states, named pair, job progress/errors and no duplicate settings. Recolour, section and change display preset: saved C2M values, run ID and suspect flags stay unchanged. Confirm and dismiss findings; verify confirmed-only CSV and selected element details. Check narrow viewports. |
| 5. Check a representative pair | After an operator confirms alignment, pass identical sampled XYZ and triangles to the worker and standalone CloudCompare. Rebase both entities together if needed for precision; disable ICP, extra sampling and any distance cutoff. | Compare by stable sample identity, report median, 95th percentile and maximum engine-to-engine difference separately from scan-to-model deviations. Investigate discrepancies before changing options. Do not run this step automatically on BS17. |

### Reference fixture

The local CloudCompare 2.14.beta (07-25-2026) check used a triangle at `(0,0,0)`, `(2,0,0)`, `(0,2,0)` and three interior scan points. All coordinates are metres. `-C2M_DIST -UNSIGNED` returned 40, 0 and 10 mm. The existing BIMvsCloud kernel happened to produce the same values; after the engine switch this is a migration baseline, not the runtime engine or the acceptance oracle. The native worker must reproduce the unsigned CloudCompare result:

| Scan XYZ (m) | CloudCompare signed (mm) | Unsigned / BIMvsCloud (mm) | At 20 mm |
|---|---:|---:|---|
| `(0.25, 0.25, -0.040)` | -40 | 40 | Suspect, not yet a finding |
| `(0.50, 0.25, 0)` | 0 | 0 | Within |
| `(0.25, 0.50, 0.010)` | +10 | 10 | Within |

Two useful additional expected cases on this triangle: `(0.25, 0.25, 0.020)` is within at exactly 20 mm; `(1, -0.030, 0.040)` is **50 mm** from the nearest edge, not 40 mm from the infinite plane. These are proposed regression cases, not measurements from a building.

References: [CloudCompare](https://www.cloudcompare.org/) · [CloudCompare source and application license](https://github.com/CloudCompare/CloudCompare) · [CCCoreLib source and API](https://github.com/CloudCompare/CCCoreLib) · [Cloud-to-Mesh Distance](https://cloudcompare.org/doc/wiki/index.php/Cloud-to-Mesh_Distance) · [Distance computation methods](https://www.cloudcompare.org/doc/wiki/index.php/Distances_Computation).
