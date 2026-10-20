# Project Architecture & Migration Guidelines for Codex

## Target Architecture Overview
This project is migrating towards an enterprise architecture utilizing:
1. **Backend:** **Rayfin** (Microsoft's Backend-as-a-Service for Microsoft Fabric) for data models, entities, authentication (Entra ID), and OneLake storage.
2. **Frontend:** **React** (Vite + Tailwind) using Rayfin's auto-generated TypeScript hooks for state, findings review, and project management.
3. **3D BIM / Scan Viewer:** Retain the current **That Open (`web-ifc`) + Three.js** viewer.
4. **Geometry Worker:** Heavy binary processing (`.e57` point clouds via `pye57`, IFC mesh generation via `ifcopenshell`, and KD-tree unsigned distance calculations) remains a dedicated Python worker / container job.

---

## 3D Viewer Integration Strategy

### 1. Understanding That Open
- **That Open (`web-ifc`) is NOT Python-based.** It is a C++/TypeScript engine compiled to **WebAssembly (WASM)** and runs entirely inside the browser.
- In this repository, the viewer operates in client-side modules:
  - `frontend/viewer.js`: Three.js rendering pipeline (60 FPS camera, clipping, shader points, picking).
  - `frontend/ifc-worker.js`: Isolated background Web Worker running `web-ifc.wasm`.
  - `frontend/ifc-panel.js`: Spatial tree navigation and property set inspection.

### 2. Iframing into React (Phase 1 / Drop-in approach)
- The existing viewer can be embedded in React via `<iframe>`:
  ```tsx
  <iframe src="http://127.0.0.1:8765" className="w-full h-full border-none" title="BIM Viewer" />
  ```
- **CRITICAL REQUIREMENT:** Currently `hemyrso/app.py` sets Content Security Policy header `frame-ancestors 'none'`. To permit iframing into the React host app, this must be updated in `app.py` to allow the React development and production origins:
  ```python
  frame-ancestors 'self' http://localhost:5173 http://localhost:3000
  ```
- Bidirectional messaging between the React host and the iframed viewer must use `window.postMessage` (e.g., synchronizing selected GUIDs, active findings, and display presets).

### 3. Native React Component (Phase 2 / Production approach)
- Mount the Three.js viewport directly inside a React component using `<canvas ref={canvasRef} />`.
- Keep the Three.js render loop decoupled from React state to avoid re-render performance drops.
- Rayfin's React hooks (`useFindings()`, `useProject()`) directly drive the property inspectors and findings review sidebar.
