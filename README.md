# Hemyrso

A HEMY web workspace for BIM and site-scan review. Native React provides projects, browser uploads and reviewed findings. That Open converts IFC into reusable Fragments and supplies the full-resolution model triangles used by analysis; model versions and IFC GlobalIds remain linked to measurements and exports.

## Native web workspace

Install Python 3.11 and Node.js/npm. From this directory in PowerShell:

```powershell
py -3.11 -m venv .venv
./.venv/Scripts/python.exe -m pip install -r requirements.txt
npm.cmd ci
./start.ps1
```

Open **http://127.0.0.1:8765**. Create a project, upload IFC and E57 files in either order, inspect and explicitly confirm alignment, run a scoped comparison, then review/export findings. Confirmed findings are exported by default; the include-all option exports every review state. Saved reviews remain available after alignment reset and reopening. After a service restart, select and reopen the project from the project list.

Unchanged models reopen from stored Fragments without reconversion. Conversion, model viewing and analysis geometry use the same That Open pipeline, with source hash, importer/settings identity and project-coordinate metadata. Display clipping/isolation/LOD do not change the measured geometry or denominator. New findings must identify the exact reviewed run.

After comparison, the **Distance heat map** panel appears below the viewport. Choose **Scan → BIM surfaces** for green–yellow–red measured points, or **BIM → compared scan sample** for coloured model-surface patches. The Scan display preset shows the measured heat points without the model; Overlay adds the BIM. The raw scan preview is hidden while the scan heat map is enabled so unmeasured points cannot be mistaken for measured evidence.

**Colour tolerance** changes the legend and colours only: green through that value, yellow at twice it and red at four times it. The panel separately shows the saved comparison tolerance; findings and stored results keep that original tolerance. Disable the heat map to return to the ordinary comparison overlay/category display.

The reverse view measures each model-patch centre against the points in the saved comparison run. It is sampled proximity, **not surface coverage or missing-element detection**. Its default maximum patch edge is 300 mm; finer spacing is available, and the actual value is displayed. Increase **Surface spacing** if the 500,000-patch safety limit is reached. Computation runs in a local browser worker, supports cancellation when controls/projects change, and regenerates on demand after reopening. Clipping, element isolation and GUID picking remain available. No reference-demo distances or percentages are reused.

The tested package set uses Fragments 3.4.8, web-ifc 0.0.77 and Three.js 0.182.0. A narrow build-time placement-precision correction checks the exact upstream source hash; installed packages remain untouched. Its identifier and tessellation settings participate in model identity. See [model-pipeline research](docs/research/thatopen-model-pipeline.md) before upgrades.

The development adapter stores uploads and derived artifacts under `.hemyrso/workspaces`, keeps original sources unchanged, and permits one active project/job. It stages and validates uploads before publication, checks artifact integrity and rejects stale writes. Defaults are 256 MiB per IFC/derived model artifact and 1 GiB per E57 scan. E57 is the supported scan format; IFC source-unit metadata requires an explicit supported SI length unit. Scan processing remains bounded as described below. **20 mm remains a provisional development tolerance**, and suspected deviations require human review.

Built assets, workers, WASM and fonts are served locally. Rayfin/Entra/OneLake hosting is a separate milestone; do not expose the loopback development API as a public multi-user service. The [Imerso workflow matrix](docs/research/imerso-workflow-matrix.md) distinguishes public product observations from our implementation choices and unknown internals.

For frontend development, keep the service running and start `npm.cmd run dev:web` in a second terminal. Open http://127.0.0.1:5173. The development proxy forwards trusted local requests while preserving rejection of foreign origins.

Native checks:

```powershell
./.venv/Scripts/python.exe -m pytest -q
npm.cmd run typecheck
npm.cmd run build:web
npm.cmd run test:model
npm.cmd run test:heatmap
npm.cmd run test:web
npx.cmd tsx web/src/api/development-client.test.ts
```

The browser checks use installed Chrome; set `CHROME_PATH` if needed. They exercise actual conversion/rendering against controlled fixtures. The migration verification report records the actual service/workshop upload workflow separately.

## Legacy workspace and measurement reference

Stop the service and run `./start.ps1 -Legacy` to use the earlier local-path interface. The instructions and behavior below describe that fallback. Its original importer and historical run provenance remain available independently of the native That Open pipeline.

Local BIM and scan deviation review using an IFC model and E57 scan. Sources stay unchanged. Geometry conversion, measurements, project files, browser assets, and reviewed findings stay on this computer.

Install Python 3.11 and Node.js with npm, then run from this directory in PowerShell:

```powershell
py -3.11 -m venv .venv
.venv/Scripts/python.exe -m pip install -r requirements.txt
./start.ps1 -Legacy
```

The start script installs frontend dependencies when absent, builds local assets, and starts the service at **http://127.0.0.1:8765**. Initial dependency installation needs internet access; the built application uses local assets. Stop it with Ctrl+C. It binds to loopback and rejects foreign Host and browser Origin headers.

Create a project with the IFC path, E57 path, and an output directory. The supplied defaults use `workshop-scan-bim-viewer/workshop.ifc` and `workshop-scan-bim-viewer/workshop.e57`, with output in `.hemyrso/workshop`. Paths may be absolute or relative to this repository. Choose an output directory separate from the source files. Only one project and one processing job are active at a time. Another application instance cannot write the same project.

Inspect the overlay and extents. Model and scan coordinates use metres; the scan preview stays in its common station frame and the saved rigid transform maps it into the model frame. Each E57 station pose is applied once by the reader. Select at least three non-collinear corresponding points to solve alignment, or review the initial overlay. Explicitly confirm alignment before comparison. Alignment residuals describe the selected point pairs and do not certify survey accuracy.

Choose a region, sampling settings, and distance threshold. **20 mm is a provisional development threshold.** Comparisons measure unsigned point-to-triangle surface distance. Larger distances are suspected deviations requiring review: clutter, unmodelled objects, scan noise, and occlusion can contribute. Unobserved surfaces remain unassessed. The tool does not detect missing elements, certify quality, establish complete coverage, or report construction progress.

E57 import decodes every station, rejects invalid/nonfinite points, and retains a deterministic bounded analysis sample (20 mm voxels and at most 250,000 retained points by default). The browser preview is capped at 100,000 points. Comparison samples the retained import sample again within the selected model-frame region, using its recorded voxel size and point cap. This is not a full-resolution scan analysis. Import decodes a full station in memory; very large stations may exceed available RAM. Unsupported IFC geometry and sampling limitations appear in project warnings.

Select a measured sample to create a finding, mark it confirmed or dismissed, and add notes. Export includes confirmed findings by default; the all-states option includes every reviewed state. CSV includes run identity, model element identity, measured coordinates in the model frame (metres), distance and tolerance (millimetres), review state, notes, and creation time. Formula-like text is prefixed with an apostrophe so spreadsheets treat it as text.

Reopen the same output directory to restore alignment, immutable comparison runs, and findings. Changing alignment clears the active overlay while preserving historical run provenance. Comparison settings produce a new run. Replacing or modifying a source invalidates cached geometry/results; import into a new output directory. Source SHA-256 hashes are checked on reopen and before comparison; live source size/timestamp changes also invalidate access. Interrupted imports reopen as interrupted and cannot masquerade as ready geometry. Retry a failed or interrupted import in a new output directory.

Projects contain a versioned `manifest.json`, bounded geometry/sample `.npz` artifacts, and a process write lock. Manifest writes and artifact replacement are atomic. Do not manually edit project manifests or artifacts; project metadata is local trusted data, not a format for untrusted project packages. No general filesystem-serving endpoint is provided.

Run the behavioral checks:

```powershell
.venv/Scripts/python.exe -m pytest -q
```

Synthetic fixtures verify the distance and persistence workflow. Real workshop measurements remain provisional until compared with independently verified site evidence.

IFC properties and navigation use That Open's pinned `web-ifc` browser parser in a local worker with a local WASM asset. Search the spatial structure or rendered elements by name, IFC class or GlobalId. Selecting a surface, navigation entry, measured sample or finding links to the same IFC identity. The inspector separates attributes, occurrence/type property sets, materials and type objects; empty relationships remain empty. Raw IFC attributes and property values retain their source units (which may differ from the viewer's metre coordinates). A failed properties parser leaves scan comparison and finding review available.

Use Overlay/Scan/Model display presets, IFC category colours, isometric/top/interior cameras, Focus, Isolate and Show all to inspect the scene. The upper Z cut uses project metres and clips model, scan and measurements consistently, including picking. Press F outside editable controls to fit the visible scene. These controls do not change comparison samples, distances, threshold, run identity or export provenance. Selected-element evidence counts only active-run samples attributed to that nearest model surface; the within-threshold ratio is sampled proximity evidence, not coverage or progress.

Frontend checks (Chrome installed at the default Windows path, or set `CHROME_PATH`):

```powershell
npm --cache .hemyrso/npm-cache run build
npm --cache .hemyrso/npm-cache run test:ui
npm --cache .hemyrso/npm-cache run test:ifc
```

The browser checks start temporary local fixture servers and do not change the running application's project. `test:ifc` reads the supplied workshop IFC, matches an element against Python's actual geometry mapping, exercises the real local WASM parser and verifies clipping/isolation picking.
