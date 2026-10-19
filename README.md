# Hemyrso

Local BIM and scan deviation review using an IFC model and E57 scan. Sources stay unchanged. Geometry conversion, measurements, project files, browser assets, and reviewed findings stay on this computer.

Install Python 3.11 and Node.js with npm, then run from this directory in PowerShell:

```powershell
py -3.11 -m venv .venv
.venv/Scripts/python.exe -m pip install -r requirements.txt
./start.ps1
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
