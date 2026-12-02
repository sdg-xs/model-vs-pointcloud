# That Open web workspace design

Status: approved for execution on 2026-10-20. The user directed implementation after reviewing the linked design and plan. Execution follows `docs/superpowers/plans/2026-10-20-thatopen-web-workspace.md`.

## Product outcome

Build a BIMvsCloud-branded web application for BIM and site-scan review, using Imerso's observable workflows as a reference. A coordinator uploads a model and scan, inspects their alignment, runs a scoped comparison, reviews findings and reopens the project in the browser. The product architecture follows this workflow rather than a preferred processing language.

That Open owns IFC conversion, reusable model assets, model viewing and IFC identity/property access. Application services own projects, scans, analysis jobs and reviewed findings. The existing comparison implementation can remain behind a worker interface while it is useful; it does not dictate the web architecture.

## Current baseline and instructions

- Current branch: `feat/local-deviation-mvp`; inspected HEAD: `413726e`.
- Final integration fixes and report are uncommitted. Preserve them before starting migration; preserve the user-supplied, currently untracked `AGENTS.md`.
- Existing code uses web-ifc for properties, IfcOpenShell for display/analysis meshes, Three.js for rendering, and local filesystem paths for import.
- The user's latest instruction supersedes the older AGENTS guidance to keep IFC mesh generation in Python. Native React integration is the selected target; the iframe suggestion is optional historical migration advice, not a prerequisite for this step.
- React/Vite/Tailwind, BIMvsCloud styling, and the Rayfin/Entra/OneLake backend direction remain relevant. Rayfin SDK names, generated hooks and available deployment resources have not been verified in this checkout.

## Selected approach and alternatives

Use a native React workspace with a That Open runtime adapter and a storage/job adapter. Implement one working upload-to-review slice first, then replace the development storage adapter with the verified hosted backend.

An iframe wrapper is a smaller initial UI change but leaves the old model pipeline and duplicate application state in place. A simultaneous React, model-engine, authentication and storage rewrite combines several independent risks. The native workspace with staged services provides the requested model ownership while keeping numerical verification manageable.

## First milestone

1. Record an evidence-backed Imerso workflow matrix with REA. Reuse the saved public capture; inspect available public tours and supplied demo/application access. Record observed behavior, inferred design and unknown internals separately.
2. Convert IFC through That Open, persist `.frag` assets and load those assets on reopen. Store source hash, importer versions/settings, model version, coordinate transform and geometry warnings with each asset set.
3. Mount the That Open runtime directly in React. Keep camera/render updates outside React state. Preserve model/scan display, tree/properties, clipping, selection, focus and isolation.
4. Upload files through browser controls. Hide local filesystem paths from the product flow. The development adapter can store assets on the local server; the interface must not require that deployment choice.
5. Compare the scan against exact triangle geometry exported from the That Open model pipeline. Preserve model-version/GUID identity from viewport through analysis, finding and export.
6. Preserve explicit alignment confirmation, sampled measurement scope, reviewed finding states and persistence.

### Ownership and data flow

Browser upload → That Open conversion worker → versioned model artifact set → storage adapter.

Stored Fragments → That Open viewport and properties.

That Open analysis mesh + scan artifact + accepted alignment + settings → analysis job → immutable comparison → reviewed findings and CSV.

The analysis mesh must represent the imported model at full analysis resolution, not the current visible, clipped, isolated or simplified display mesh. Include element placements, instancing and unit conversion exactly once. Record a `modelToProject` matrix; project coordinates are metres with Z up. Renderer offsets never enter measured coordinates.

### Core contracts

- Model identity: `{ projectId, modelVersionId, sourceSha256 }`; an element is identified by `{ modelVersionId, guid }`.
- `ModelAssetSet`: schema version 1; identity; importer package versions/settings; source units; `modelToProject`; bounds; element table; warnings; artifact SHA-256/size inventory for source IFC, Fragments and analysis mesh.
- Analysis mesh: flattened, fully placed triangle buffers in project metres: float64 XYZ positions, uint32 triangle indices and uint32 triangle-to-element indices. Each buffer layout count is its scalar typed-array length: position count is three times vertex count, index count is three times triangle count, and triangle-element count equals triangle count. Metadata records byte lengths/counts; GUIDs live in the element table. No parser-local Express ID is persisted as an element identity.
- `AnalysisRequest`: project/model/scan versions, artifact hashes, confirmed alignment revision/matrix, region, tolerance, voxel size and point cap.
- Results carry those identities and the exact sampled denominator. A failed job leaves valid imported assets available for retry.

The initial adapter retains a single active project/job. It is a development service, not a multi-user deployment. Uploads are staged and validated before atomic publication. Use server-generated artifact IDs; no arbitrary filesystem route. IFC/derived mesh limits default to 256 MiB each, scan upload to 1 GiB, configurable at the service boundary. Report size limits before conversion/upload and clean up cancelled staging files.

## Numerical and lifecycle acceptance

- Known planes at 0, 10 and 40 mm produce distances within 1 mm; a 20 mm tolerance flags 40 mm and accepts 10 mm. Compare triangles, not nearest vertices.
- Millimetre IFC units, rotated placements, repeated geometry, large translations and Z-up conversion are verified against known fixtures. A displayed selection and measured attribution resolve to the same version/GUID.
- The workshop model retains required renderable classes; differing tessellation counts from the previous importer are recorded rather than treated as automatic failure. Unsupported classes produce explicit warnings.
- Old worker responses, cancelled conversions and stale uploads cannot populate another project/version. React StrictMode mount/unmount releases workers, models and render resources.
- Reopen loads persisted Fragments without reconverting unchanged IFC. Source/settings/version changes produce a new asset identity. Existing runs retain their original converter provenance and are not silently relabelled.
- Display changes preserve active run identity, coordinates, sample count and denominator. Alignment changes invalidate the active overlay while retaining historical findings.
- Source hashes remain unchanged, and confirmed/dismissed findings survive reopen and export.

## Hosting follow-on

That Open is the model engine and asset format layer. Storage, authentication, permissions and job execution are separate application services. The next subsystem connects the storage/job contracts to the verified Rayfin/Entra/OneLake environment, with tenant/project authorization and server-side analysis execution. Do not invent generated hooks or expose the current loopback API publicly. A hosted release requires this follow-on; the first milestone is a functioning web workspace with a development backend.

Missing-element classification, coverage/progress percentages, clash prediction and automatic BIM updates each need their own evidence and acceptance tests. The first milestone does not infer those capabilities from unsigned distances.

## Reference evidence

- Existing Imerso REA capture: `docs/research/imerso-public-rea.json`, evidence `ev_44058459a34d35b6386486fd5e463cb6668d5dceca7e13c352435a9107fe8830`. Public product behavior only; no internal algorithm evidence.
- [That Open IFC import and reusable Fragments](https://docs.thatopen.com/Tutorials/Components/Core/IfcLoader), checked 2026-10-20. Conversion-once/reuse is documented; default imported class coverage needs inspection.
- [That Open Fragments lifecycle](https://docs.thatopen.com/Tutorials/Components/Core/FragmentsManager), checked 2026-10-20.
- Existing numerical and integration baseline: `docs/verification/2026-10-20-mvp.md`.
