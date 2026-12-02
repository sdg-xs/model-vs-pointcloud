# Project Architecture & Migration Guidelines for Codex

## Target Architecture Overview
This project is migrating towards an enterprise architecture utilizing:
1. **Backend direction:** **Rayfin**, Entra ID authentication and OneLake storage remain the intended hosted application services. Verify available SDKs, service contracts and deployment resources before using them; do not invent generated hook or API names. The first milestone can use a development storage/job adapter.
2. **Frontend:** A native **React** (Vite + Tailwind) web workspace for browser uploads, project management and findings review, with the existing project styling.
3. **3D BIM / Scan Viewer:** **That Open (`web-ifc` / Fragments) + Three.js** owns IFC conversion, reusable model assets, viewing and IFC identity/property access. Persist Fragments for reopen and derive the full-resolution analysis mesh from the same imported model pipeline.
4. **Analysis services:** Scan processing and comparison run behind a worker/job interface; the product workflow and verified geometry contracts determine implementation choices, not a required programming language. Existing Python scan/distance code may remain while useful. IfcOpenShell mesh generation is the legacy baseline, not the target IFC conversion pipeline. Compare sampled points against exact triangles, not nearest vertices, and preserve model-version/GUID identity and coordinate provenance.

---

## 3D Viewer Integration Strategy

### 1. Understanding That Open
- **That Open (`web-ifc`) is NOT Python-based.** It is a C++/TypeScript engine compiled to **WebAssembly (WASM)** and runs entirely inside the browser.
- In this repository, the viewer operates in client-side modules:
  - `frontend/viewer.js`: Three.js rendering pipeline (60 FPS camera, clipping, shader points, picking).
  - `frontend/ifc-worker.js`: Isolated background Web Worker running `web-ifc.wasm`.
  - `frontend/ifc-panel.js`: Spatial tree navigation and property set inspection.

### 2. Native React Workspace (Selected target)
- Mount the That Open/Three.js viewport directly inside a React component using a container or `<canvas ref={canvasRef} />` as appropriate for the runtime.
- Keep the Three.js render loop decoupled from React state to avoid re-render performance drops; dispose workers, models and render resources on unmount.
- Application storage/job adapters drive project and finding state. Connect verified Rayfin contracts in the hosted follow-on rather than assuming hooks such as `useFindings()` or `useProject()` exist.
- Browser uploads replace server filesystem paths in the product flow. Keep model conversion, artifact persistence, confirmed alignment, comparison provenance and reviewed findings consistent across reopen.

### 3. Optional Historical Iframe Bridge
- An iframe is an optional temporary integration approach, not a prerequisite for the native workspace. The legacy viewer can be embedded via:
  ```tsx
  <iframe src="http://127.0.0.1:8765" className="w-full h-full border-none" title="BIM Viewer" />
  ```
- **Only if an iframe bridge is used:** `hemyrso/app.py` currently sets Content Security Policy header `frame-ancestors 'none'`. Permit only the explicitly selected host origins. For example, for local development:
  ```python
  frame-ancestors 'self' http://localhost:5173 http://localhost:3000
  ```
- Bidirectional messaging between the React host and the iframed viewer must use `window.postMessage` with validated origins and message shapes (e.g., synchronizing selected GUIDs, active findings, and display presets). Production origins must be configured explicitly if this bridge is deployed.
