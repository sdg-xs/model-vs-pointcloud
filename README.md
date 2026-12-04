# BIMvsCloud

A web workspace for BIM and site-scan review. Native React provides projects, browser uploads and distance-map visualization. That Open converts IFC into reusable Fragments and supplies the full-resolution model triangles used by analysis; model versions and IFC GlobalIds remain linked to measurements.

Existing storage paths, Python module names and environment variables retain their original identifiers for compatibility with saved projects and deployments.

## Native web workspace

### Quick start (fresh clone)

On Windows, install these once:

- [Python 3.11](https://www.python.org/downloads/) with the `py` launcher
- [Node.js 22 LTS](https://nodejs.org/) (includes npm)
- [Git](https://git-scm.com/)
- [Visual Studio 2022 Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) with the **Desktop development with C++** workload (includes MSVC and CMake)

Then, in PowerShell:

```powershell
git clone https://github.com/sdg-xs/model-vs-pointcloud.git
cd model-vs-pointcloud
npm.cmd run dev
```

Open **http://127.0.0.1:5173**. Nothing else needs to be installed by hand: the first run creates `.venv` and installs `requirements.txt`, runs `npm ci`, downloads the pinned CCCoreLib source and builds the comparison engine. Expect several minutes and internet access on first run; later starts take seconds and only rebuild what changed (for example after `git pull`).

### Run the optimized build (deployment)

After `npm run dev` has completed once (so `.venv`, `node_modules` and the comparison engine exist), stop it and run:

```powershell
npm.cmd run start
```

This builds the production frontend into `web/dist` and serves the app and API together from **http://127.0.0.1:8765**, without Vite or file watching. Project data is stored under `.hemyrso/workspaces` in the repository folder; back it up or keep it when updating. The service listens on loopback only and has no authentication, so it is for a single user on that machine; hosted multi-user deployment (Rayfin/Entra/OneLake) is a separate milestone.

### Development

On first run, the launcher installs the pinned JavaScript and Python dependencies and builds the pinned CCCoreLib worker if missing; this requires internet access. It starts the local API and Vite together. Open **http://127.0.0.1:5173** and press Ctrl+C in the terminal to stop both. While it runs, saving a Python file under `hemyrso/` restarts only the API, and saving `native/cc-distance/main.cpp` or its `CMakeLists.txt` rebuilds the C2M worker, so a browser refresh always reaches current backend code. A restart cancels any comparison that is running. Ports 5173 and 8765 must be free; stop an existing application instance before starting another. Create a project, upload an IFC or That Open Fragments (`.frag`) model and a Gaussian splat PLY site scan in either order, inspect and lock the scan placement, run a full-point comparison, then view the distance map. The native workspace no longer shows finding review, export, or selected-element panels; existing findings remain stored. After a service restart, select and reopen the project from the project list.

Problems appear in a banner at the bottom of the right-hand workspace panel, below Review/Compare, with a plain-language cause, what to do next, and collapsible technical details you can copy. Where there is a direct fix, the banner offers it: **Run comparison again**, **Use voxel sampling** when a full-resolution run exceeds available memory, **Load scan again**, **Reload results** or **Retry now**. If the API stops, the status shows *Reconnecting…* and the workspace reconnects on its own; the banner appears only if the service stays unreachable for 15 seconds. Out-of-date project state is refreshed automatically before the message is shown, so repeat the action. An interrupted job is never resumed automatically.

New comparisons require the native CCCoreLib worker described below. If it is missing, comparison is unavailable; the application does not fall back to another engine.

The desktop sidebar divides its height equally between Project, Model and Point Cloud; each section scrolls when needed. The project panel lists every project; click one to open it. **Create** and **Delete** sit above the list: Create asks for a project name, and Delete opens a list of projects with checkboxes and a delete button at the bottom. Deleting removes the project's folder, including its uploaded model and scan, results and findings, and cannot be undone. Original source files outside the app are not touched. A project cannot be deleted while a job or upload is running in it or while another application instance has it open. Uploads can be cancelled in the project panel; progress appears in the review workspace. **Scan → Fit** frames the visible scan on its own, even before its coordinates are registered to the model.

In **Review → Scans**, select a scan by name or click the visible scan in the viewer. Selection highlights the scan and shows **Move** and **Rotate** without changing the view or section box. Unlock the scan and show it if needed to enable the controls, then drag its axes or rings. Press Escape during a drag to cancel it. Check the overlay, then use the scan's lock button to confirm its placement before comparing. Unlocking clears the active result while preserving historical reviews and the original PLY. Locks and placements are saved per model–scan pair; one scan is open at a time, and selecting another opens it. An active section box keeps clipping while the scan is selected; its handles pause during scan placement. Choose a section-box tool to edit the box again.

To see inside an aligned scan and BIM, choose **Overlay** and click **Section box**. The box starts at the model bounds. **Resize** shows a grip at the centre of each face: drag one to move that face while the opposite face stays put. **Rotate** shows a 3D gizmo: drag a coloured ring to turn the box smoothly about its centre; it snaps within 5 degrees of a 90-degree multiple. **Move** lets you drag anywhere on the box to slide it parallel to the screen; orbit to move in a different plane. Drag outside the controls to orbit normally. All three tools clip the BIM, Gaussian splats, scan points and heat maps without changing model geometry, alignment or the comparison region. Click **Section box** again to turn clipping off; turning it back on restores your box for the current model.

Under **Model** and **Point Cloud**, **Upload** opens a file picker. Click a filename to open it; one model and one cloud can be open at a time. Use the **eye** beside an open filename to hide or show it without changing alignment, measurements, or which file is open. Both can be hidden. The viewer's **Model**, **Scan**, and **Overlay** presets also update the eyes. **Delete** opens a checklist for that list only. Removing the open file leaves its slot empty. A new model–scan pair requires its placement to be checked and locked; returning to a previously saved pair restores its placement and lock. Changing the pair clears the active result; deleting an inactive file does not. Saved runs, findings and original files are kept.

New uploads show the filename from the picker. On reopening an older project, the app recovers a missing name if exactly one IFC or PLY in `test_files` matches its size and SHA-256. Otherwise the list keeps a short fingerprint rather than guessing a name.

Unchanged models reopen from stored Fragments without reconversion. Conversion, model viewing and analysis geometry use the same That Open pipeline, with source hash, importer/settings identity and project-coordinate metadata. Display clipping/isolation/LOD do not change the measured geometry or denominator. New findings must identify the exact reviewed run.

Imported `.frag` files retain their original conversion settings and do not include an IFC source artifact. Their stored coordination transform is reversed to recover project coordinates. Tessellation, element coverage and placement precision already baked into third-party files cannot be recovered; the importer records a provenance warning.

The right-hand workspace contains scan placement and comparison. Click the 3D canvas to focus it; **W/S** move forward/back relative to the camera, **A/D** strafe, and **Q/E** move vertically. Hold **Shift** to move faster. Left-drag looks around from the camera position, right-drag pans, middle-drag orbits the target, and the wheel zooms. The native viewer decodes all finite source PLY centres for its point display. Use the viewer's **Points / 3DGS** switch to choose between points and Gaussian splats; their counts appear in the button tooltips. Choosing 3DGS turns off the distance map so the splats are visible. Full-resolution display uses more browser and GPU memory, and very large scans may exceed available resources. Workspace comparisons read every finite centre from the original PLY. Progress appears beneath **Run comparison**. C2M uses an automatically chosen octree level for spatial indexing; the level does not subsample the points. The worker keeps the model loaded and measures scan points in bounded batches; the batch size is derived from available physical memory and model size, up to 100,000 points. Full-resolution measurements are preserved in disk-backed result arrays and delivered to the viewer in bounded pages. The preflight estimates temporary staging and result-disk capacity, model size and the worker's 32-bit point-count limit; it rejects a run explicitly if the estimate is insufficient rather than silently dropping measurements. The estimate is not a guarantee, and resource availability can change. Explicit voxel sampling remains an opt-in alternative; region bounds and sampling controls are also available through the API. Historical NPZ results remain readable. For very large runs, the viewer displays at most one million evenly spaced measured points; the interface reports displayed and measured counts separately, and this display limit never changes stored measurements or findings. Toggle **Distance map** in the viewer toolbar and adjust its colour range in **Compare**. The range defaults to 0–80 mm; changing it does not change measurements or findings. Distances at or below the minimum are green, distances at or above the maximum are red, and intermediate colours interpolate across the range. The map shows scan-to-BIM distances on measured points. The Scan display preset shows the measured distance points without the model; Overlay adds the BIM. The raw scan points are hidden while the distance map is enabled so unmeasured points cannot be mistaken for measured evidence.

The workspace uses an internal 20 mm comparison threshold for compatibility with existing results and findings; it is not a configurable pass/fail criterion in the visual-inspection interface. Saved runs retain their original threshold. Disable the distance map to return to the ordinary comparison overlay/category display.

Model element picking is disabled in the workspace; scan placement and section clipping remain available. No reference-demo distances or percentages are reused.

The tested package set uses Fragments 3.4.8, web-ifc 0.0.77 and Three.js 0.182.0. A narrow build-time placement-precision correction checks the exact upstream source hash; installed packages remain untouched. Its identifier and tessellation settings participate in model identity. See [model-pipeline research](docs/research/thatopen-model-pipeline.md) before upgrades.

The development adapter stores uploads and derived artifacts under `.hemyrso/workspaces`, keeps original sources unchanged, and permits one active project/job. It stages and validates uploads before publication, checks artifact integrity and rejects stale writes. IFC, Fragments, derived model artifacts and splat PLY uploads have no configured size cap; large files can still exceed available browser memory or disk space. Binary little-endian Gaussian splat PLY is the only supported scan format (E57 is no longer accepted); IFC source-unit metadata requires an explicit supported SI length unit. Scan processing remains bounded as described below. **20 mm remains a provisional development tolerance**, and suspected deviations require human review.

### Build the local CCCoreLib worker

From an x64 Visual Studio Developer PowerShell with Git and CMake installed:

```powershell
git clone https://github.com/CloudCompare/CCCoreLib.git native\cc-distance\vendor
git -C native\cc-distance\vendor checkout 38bd1542efa51db7e1afd93c61102a86210e2f1c
git -C native\cc-distance\vendor submodule update --init --recursive
cmake -S native\cc-distance -B native\cc-distance\build -G "NMake Makefiles" -DCMAKE_BUILD_TYPE=Release "-DCCCORELIB_SOURCE_DIR=$PWD\native\cc-distance\vendor"
cmake --build native\cc-distance\build
```

The build checks both pinned source revisions and tracked-source cleanliness. The worker executable and `CCCoreLib.dll` remain in the ignored build directory; alternatively set `HEMYRSO_C2M_WORKER` to an explicitly built executable. The worker uses unsigned, robust, uncapped exact C2M with a recorded nonzero octree level. Model and scan share a double-precision local origin before float32 conversion; inputs are rejected if conversion rounding exceeds 0.01 mm. Closest locations and triangle indices are retained. Boundary attribution is unresolved, and other engine-selected element attribution is not proof of unique ownership. Existing Python-engine runs remain readable with their original results.

This is a development build, not an approved distribution. CCCoreLib is LGPL-2.0-or-later and its pinned nanoflann dependency has a BSD license; retain the upstream notices and complete license, dependency and relinking review before distributing binaries. No CloudCompare application GUI code is included. The small reference fixture and synthetic surfaces have been checked; a representative, independently aligned CloudCompare comparison is still required before treating results as validated survey evidence.

Built assets, workers, WASM and fonts are served locally. Rayfin/Entra/OneLake hosting is a separate milestone; do not expose the loopback development API as a public multi-user service. The [Imerso workflow matrix](docs/research/imerso-workflow-matrix.md) distinguishes public product observations from our implementation choices and unknown internals.

For frontend-only development, keep the service running and start `npm.cmd run dev:web` in a second terminal. The development proxy forwards trusted local requests while preserving rejection of foreign origins.

Native checks:

```powershell
./.venv/Scripts/python.exe -m pytest -q
npm.cmd run typecheck
npm.cmd run build:web
npm.cmd run test:model
npm.cmd run test:heatmap
npm.cmd run test:dev
npm.cmd run test:web
npx.cmd tsx web/src/api/development-client.test.ts
```

The browser checks use installed Chrome; set `CHROME_PATH` if needed. They exercise actual conversion/rendering against controlled fixtures. The migration verification report records the actual service/workshop upload workflow separately.

### Local BS17 test data

Place `BS17-IFC.ifc`, `BS17-PLY-aligned.ply` and `BS17_01_MOTEK_26-07-17_133736(PLY)-aligned.ply` in `test_files/`. These large local inputs are not versioned.

Upload the IFC under **Model** and the PLY under **Point Cloud**. The PLY headers say `viewer_local_z_up`; their recorded translations are already baked in. The BS17 IFC is in shared coordinates roughly 584 km east and 6,639 km north of the origin. Do **not** apply the PLY translations again, guess a georeferencing offset, or confirm alignment from the filenames. Keep these tests separate from survey findings.

The `-aligned.ply` vertices are in the scan-objectification viewer frame: the IFC loaded with the default That Open `IfcImporter`, rotated Z-up and recentred on the Fragments model box. For BS17 that frame maps to project metres by the translation `(583751.2176079703, 6638565.723638462, 53.75873123214562)` (reproduced headlessly with Fragments 3.4.8 and 3.6.0; IfcSite has no map conversion, so no EPSG code is recorded). `BS17-PLY-aligned-ifc-coords.ply` and `BS17_01_MOTEK_26-07-17_133736(PLY)-aligned-ifc-coords.ply` are copies with byte-identical vertex data and scanner-style header comments `offsetx`/`offsety`/`offsetz` (project = vertex + offset), keeping float32 precision. Create such a copy with:

```powershell
./.venv/Scripts/python.exe -m hemyrso.ply_offset SOURCE.ply OUTPUT.ply --offset "583751.2176079703" "6638565.723638462" "53.75873123214562"
```

Uploading a PLY with all three offset comments proposes that translation as an **unlocked** alignment. Incomplete or invalid offset comments add a warning and propose nothing. Check the overlay, adjust the scan if needed, then lock it before comparing.

Set `$env:MODEL_BS17='1'` for the optional real-IFC pass of `npm run test:model`; the small deterministic geometry fixtures still run without the private files.

**Spark.js research:** Both PLYs have XYZ, DC colour coefficients, opacity, three scales and a quaternion: they match the original Gaussian PLY layout supported by [Spark's loader](https://sparkjs.dev/docs/loading-splats/). The [2.4.0 npm package](https://www.npmjs.com/package/@sparkjsdev/spark/v/2.4.0) is MIT-licensed and declares `three >=0.180.0`, which includes this app's `0.182.0`. The workspace renders the open PLY with a lazily loaded Spark [SplatMesh](https://sparkjs.dev/docs/splat-mesh/) in the existing Three.js scene, using the same alignment matrix as the scan centres; the **Splats** toolbar toggle switches between splats and centre points. Rendering subtracts a whole-metre origin from the BIM, scan layers, clipping planes, and heat-map geometry before GPU transforms, while the runtime API retains project coordinates; splats use Spark's `extSplats` representation to avoid the default float16 centre quantization. This prevents float32 world-coordinate precision loss from producing stripes and orbit jitter at shared-coordinate northings. Spark needs `blob:` workers, so the CSP allows `worker-src 'self' blob:`. The whole PLY is read into browser memory: 4.78M splats load in about 15 s; the 10.93M-splat file is untested in the browser. Spark recommends [precomputed, paged RAD for large assets](https://sparkjs.dev/docs/lod-getting-started/). Measurement uses only the decoded Gaussian centres, never Spark's quantized display data.

## Legacy workspace and measurement reference

Stop the service and run `./start.ps1 -Legacy` to use the earlier local-path interface. The instructions and behavior below describe that fallback. Its original importer and historical run provenance remain available independently of the native That Open pipeline.

Local BIM and scan deviation review using an IFC model and a Gaussian splat PLY scan. Sources stay unchanged. Geometry conversion, measurements, project files, browser assets, and reviewed findings stay on this computer.

Install Python 3.11 and Node.js with npm, then run from this directory in PowerShell:

```powershell
py -3.11 -m venv .venv
.venv/Scripts/python.exe -m pip install -r requirements.txt
./start.ps1 -Legacy
```

The start script installs frontend dependencies when absent, builds local assets, and starts the service at **http://127.0.0.1:8765**. Initial dependency installation needs internet access; the built application uses local assets. Stop it with Ctrl+C. It binds to loopback and rejects foreign Host and browser Origin headers.

Create a project with the IFC path, splat PLY path, and an output directory. The defaults use `test_files/BS17-IFC.ifc` and `test_files/BS17-PLY-aligned.ply`, with output in `.hemyrso/bs17`. Paths may be absolute or relative to this repository. Choose an output directory separate from the source files. Only one project and one processing job are active at a time. Another application instance cannot write the same project.

Inspect the overlay and extents. Model and scan coordinates use metres; the scan preview stays in its common station frame and the saved rigid transform maps it into the model frame. PLY centres are read in file coordinates; header translations are not reapplied. Complete `offsetx`/`offsety`/`offsetz` comments are proposed as an unconfirmed translation instead. Select at least three non-collinear corresponding points to solve alignment, or review the initial overlay. Explicitly confirm alignment before comparison. Alignment residuals describe the selected point pairs and do not certify survey accuracy.

Choose a region, sampling settings, and distance threshold. **20 mm is a provisional development threshold.** Comparisons measure unsigned point-to-triangle surface distance. Larger distances are suspected deviations requiring review: clutter, unmodelled objects, scan noise, and occlusion can contribute. Unobserved surfaces remain unassessed. The tool does not detect missing elements, certify quality, establish complete coverage, or report construction progress.

PLY import validates the binary vertex layout against the file size, memory-maps the vertices, reads XYZ Gaussian centres in 1,000,000-vertex chunks, rejects nonfinite centres, and retains a deterministic bounded analysis sample (20 mm voxels and at most 250,000 retained points by default). The browser preview is capped at 100,000 points. Comparison samples the retained import sample again within the selected model-frame region, using its recorded voxel size and point cap. This is not a full-resolution scan analysis; splat extent, colour and opacity are not measured. Unsupported IFC geometry and sampling limitations appear in project warnings.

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

The browser checks start temporary local fixture servers and do not change the running application's project. `test:ifc` reads the local BS17 IFC, matches an element against Python's actual geometry mapping, exercises the real local WASM parser and verifies clipping/isolation picking.
