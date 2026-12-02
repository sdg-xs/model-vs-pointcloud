# That Open model pipeline evidence ? 20 October 2026

## Verified package/API contract

Locked versions: `@thatopen/fragments 3.4.8`, `@thatopen/components 3.4.9`, `three 0.182.0`, `camera-controls 3.1.2`, `web-ifc 0.0.77`. `npm ls` confirms one deduplicated copy of each. Fragments declares Three `>=0.182.0` and web-ifc `>=0.0.77`; Components declares Fragments `~3.4.7` and camera-controls `>=3.1.2`. The apparent compatible web-ifc **0.0.78 actually fails conversion**: `BindingError: function StreamMeshes called with 4 arguments, expected 3`. The browser fixture proves 0.0.77 works; do not upgrade from peer ranges alone.

Official [IfcLoader documentation](https://docs.thatopen.com/Tutorials/Components/Core/IfcLoader), checked 2026-10-20, recommends convert-once/reuse, warns default class coverage is limited, and recommends the Fragments library directly for customization. The adapter follows that documented lower-level route. [Fragments source](https://github.com/ThatOpen/engine_fragment) is MIT licensed; installed public declarations and distributed implementation were inspected, not inferred from marketing documentation.

Conversion uses `IfcImporter.process({bytes,id,progressCallback})`. A preliminary `IfcDecoderStream`/`IfcParserStream` pass resolves the project's `UnitsInContext` and `IfcUnitAssignment`, expands importer element classes for every represented GUID-bearing entity, and inventories represented GUIDs for missing-geometry warnings. The browser worker bundles the pinned package and loads the matching local `web-ifc.wasm`. No runtime CDN is needed. `@thatopen/fragments/worker` resolves to the package's self-contained `dist/Worker/worker.mjs`; serve it with JavaScript MIME type.

Full analysis extraction loads persisted Fragments with `FragmentsModels.load`, enumerates `getItemsIdsWithGeometry`, resolves `getGuidsByLocalIds`/`getItemsData`, and calls `getItemsGeometry(ids, 0 /* CurrentLod.GEOMETRY */)`. Installed `GeometryHelper.getSampleGeometry` returns full position/index buffers and each instance's `sample.transform`; the transform must be applied once per sample. This is independent of visible tiles, wires, clipping, isolation, raycast meshes and renderer LOD. An explicit numeric zero avoids the package's ambient const-enum/isolatedModules declaration conflict; the installed runtime enum was verified as GEOMETRY=0.

## Precision correction and provenance

The installed IFC reader `dist/Importers/IfcImporter/src/geometry/ifc-file-reader.mjs` hardcodes occurrence x-axis rounding to 1/1000 and y-axis/position rounding to 1/100000. This is not exposed through a public importer setting. A 37-degree, 20-metre occurrence at coordinates (1000000,2000000,30) failed the 1-mm fixture, with minimum Y drift of 1.854 mm. Earlier workshop planar bounds drifted up to 2.497 mm.

`web/src/model/build-precision-patch.mjs` applies a narrow build-time correction: both placement precisions become 1e9. It checks the complete unmodified upstream file SHA-256 `76a554c291004ed5032e1ae93b8a0ad079da111a255d9632d7e16d3ca60aafa9` and the single exact replacement site, rejecting any unreviewed package change. It never edits node_modules. Both the test conversion worker and Vite dev/production conversion workers use this helper. The patch identifier `fragments-3.4.8-placement-1e9-v1` is part of importer settings/content identity, so cached rounded models cannot be relabelled as corrected models. Maintenance requires reviewing the upstream fix/source hash when upgrading; this should be removed when an upstream configurable/fixed implementation passes these fixtures.

The public geometry settings additionally increase plane precision from 1e3 to 1e6, and explicit web-ifc `CIRCLE_SEGMENTS:128` avoids the original coarse curved tessellation. All settings and pinned versions are recorded and included in model identity. These are tessellated triangle surfaces, not analytic CAD surfaces.

## Coordinate and artifact contract

`web/src/model/contracts.ts` is the shared TypeScript contract. All flat matrices use **column-major storage and column vectors** (Three.js `fromArray`). `modelToProject` maps the importer's already-metre, Y-up coordinates to project metres/Z-up with X rotation +90 degrees. It does **not** take raw IFC millimetres. web-ifc/Fragments applies source units and occurrence placements; the flattening applies each returned sample transform followed by `modelToProject`, exactly once. Source unit metadata records the original scale. Project analysis positions must never receive another unit, frame or display-offset transformation.

The binary mesh has no header: little-endian Float64 XYZ scalar positions, followed by Uint32 triangle vertex indices, followed by Uint32 triangle-element indices. `manifest.mesh` records every byte offset, byte length and scalar count. `manifest.counts.vertices` is positions.count/3; triangles is indices.count/3 and triangleElements.count. `manifest.elements[triangleElements[t]]` identifies triangle t by GUID/type/name. Express IDs remain transient engine handles and are never stored as application element identities. Artifact inventory is SHA-256 and byte size for IFC, Fragments and mesh. Prepared assets carry blobs; stored assets carry opaque server-generated artifact IDs and load `/api/assets/{artifactId}` with integrity verification. Stored reopen does not instantiate the IFC importer.

For a `.frag` source, the persisted source is the Fragments artifact and no IFC artifact exists. The adapter reverses the file's coordination matrix before applying the Y-up to Z-up project transform to both analysis and display. Third-party conversion settings, tessellation, class coverage and placement rounding are already baked in and are recorded as a provenance warning; they cannot be repaired during import.

The runtime owns one Three scene containing native Fragments BIM and scan/results points, camera controls, renderer, fragment workers and event listeners. Display and alignment preferences are cached before asynchronous overlays arrive. `setAlignment` accepts a column-major rigid scan-to-project matrix; results positions are already project coordinates. `getAnalysisMesh` returns independent copies. Selection carries project/version/GUID and viewport hits include a project-coordinate point. `dispose` is idempotent and releases canvas, workers, materials, geometry, controls, resize observer and frame loop. UI must dispose a resolved stale load before retaining a replacement runtime.

## Fixture proof

`npm run test:model` initially failed with `AssertionError: model adapter is absent`, before implementation. Subsequent deliberate RED cases covered unrelated SI unit assignment overriding project units, offset-container viewport picking, arbitrary-angle placement rounding, and async overlays ignoring cached display visibility. Each is now GREEN with the actual engine/browser, not geometry mocks.

The checked-in IFC fixture uses project millimetres, an unused alternate metre unit, five required represented classes, one reused geometry representation, 37-degree/20-metre rotated occurrences, and million-metre translations. Tests assert all five exact GUID/type mappings and every element bound within 0.001 m. Triangle distances at 0/10/40 mm agree within 1 mm; 20-mm tolerance accepts 10 and flags 40. An actual displayed viewport hit is within 1 mm of the analysis triangles with identical version/GUID. Tests exercise clipping/isolation picking, unchanged analysis hash under clipping/isolation/camera/category colors, deterministic Fragments and mesh hashes, changed-source identity, pre-abort/in-conversion/replacement cancellation, stored artifact reload with importer construction disabled, canvas cleanup, zero live workers and double disposal. Screenshot comparisons verify that asynchronously added overlays inherit visibility and active clipping, then visibly render when enabled/unclipped.

## Actual workshop conversion

Source SHA-256 remains `c72026b3359c2996d6824fc2d254d205c8ed6f688db0fdbf292d1351eb8c5334`. Corrected browser conversion/extraction took 2.989 seconds in the verification Chrome run (includes local source read and test artifact posting; not a benchmark). Retained **30 elements, 61044 vertices and 38640 triangles**, with **zero represented-GUID geometry warnings**.

| Class | Retained elements |
|---|---:|
| IFCFURNITURE | 12 |
| IFCWALL | 7 |
| IFCTANK | 2 |
| IFCELEMENTASSEMBLY | 1 |
| IFCOUTLET | 3 |
| IFCELECTRICDISTRIBUTIONBOARD | 2 |
| IFCWINDOW | 1 |
| IFCBUILDINGELEMENTPROXY | 1 |
| IFCSLAB | 1 |

Bounds (metres): min `[-10.346769448995722, -5.154562139586549, -0.17294168960602752]`, max `[3.639827636838943, 3.0784907340924477, 5.436345450622256]`.

| Artifact | Bytes | SHA-256 |
|---|---:|---|
| ifc | 1306585 | `c72026b3359c2996d6824fc2d254d205c8ed6f688db0fdbf292d1351eb8c5334` |
| fragments | 283683 | `4fb9f9906bfebbea599e9ff7779cc9c3ace4f033b380af79103dbce5731de293` |
| mesh | 2083296 | `ce97e3626ee8d882b9ffeb29b42abc11f74a78d7b15aa319f738cc1895b63b3b` |

The old IfcOpenShell importer produced 24,220 triangles; default uncorrected Fragments/web-ifc produced 19,152. Per-GUID comparison confirms all 30 elements are present. After correction and CIRCLE_SEGMENTS128, planar objects retain their exact former triangle counts and maximum bound differences below 0.001 mm. The extra triangles occur in curved tanks, chairs, computer assemblies and bins. For example Tank1 changes 1236?3128 triangles; TrashCan1 changes1008?2536. Their bounds now differ from the former tessellation by0.389/0.339mm respectively. Chair2's bounds differ by1.566mm from the old independently tessellated shape; neither tessellation's bounds are an analytic-reference proof. No geometry was silently omitted to obtain a matching triangle count.

Detailed generated proof and all per-GUID counts/bounds are at ignored `.hemyrso/verification-thatopen/workshop-proof.json` and `tessellation-comparison.json`; source data paths remain unchanged.

## Limits

Only explicitly resolved project SI metre/prefix length units are accepted; unsupported/conversion-based units and multiple/ambiguous projects fail clearly. The preliminary metadata pass retains IFC entities in browser memory, and conversion/extraction builds full arrays. IFC, Fragments and derived model artifacts have no configured size cap, but remain constrained by available memory and storage. Very large production models need streaming/server conversion and a reviewed georeferencing/render-origin strategy. The million-coordinate fixture proves analysis precision; GPU scan points are Float32 display data and do not define measured coordinates. Unsupported represented elements produce persisted warnings; warnings are not a claim of complete semantic coverage. Scan/results point picking is not supplied by this model adapter; model GUID picking and numeric alignment controls are available. Hosted authorization/storage and multi-user concurrency remain outside this task.
