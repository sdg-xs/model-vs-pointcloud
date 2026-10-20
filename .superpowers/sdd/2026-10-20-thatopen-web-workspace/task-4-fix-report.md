# Task 4 review fixes

Addressed both P2 findings from `task-4-review.md` and the controller's real development-proxy failure.

## Delayed creation versus newer project selection

The isolated React hook regression delays a successful project-creation response, explicitly opens a second project, then releases creation. Before the fix, `npm run test:web` failed with project `p3` instead of the newer requested `p2`. Creation now captures the workspace generation and checks it, along with mount state, before applying the asynchronous project list or calling open. The same regression passes.

## Searchable IFC hierarchy

The inspector now consumes `ModelRuntime.getNavigation()` from model follow-up commit `2d3af7f`, rather than flattening the analysis manifest into a select. It renders expandable hierarchy branches and searches case-insensitively by name, IFC class or GUID while retaining matching ancestors. The model adapter supplies actual spatial nodes and rendered elements, without changing canonical triangle identity mapping. Container selection shows its current runtime properties; focus/isolate are disabled for nodes without renderable geometry. Historical review rows continue showing persisted version/GUID evidence without querying the current model for historical identity.

Navigation loading is scoped to the current runtime/generation and clears on replacement; disposed-runtime responses cannot populate a new project. Browser checks exercise class/name/GUID search, collapse/expand, project container properties and disabled geometry operations, as well as the existing measurement/GUID review linkage.

## Vite origin rewrite

Ordinary browser fetch GET/POST proxying already passed. The controller's PowerShell request failed because `HttpWebRequest` sends `Expect: 100-continue`. Vite's bundled http-proxy deliberately skips its `proxyReq` event when the outgoing request has an Expect header, so the previous rewrite callback never ran. A real Vite server plus isolated upstream echo regression reproduced RED: trusted origin remained `http://127.0.0.1:5173` instead of the backend origin. Moving the narrowly allowed rewrite into Vite's pre-proxy bypass hook produces GREEN, including streamed request-body preservation. Foreign origins remain unchanged.

`npm run test:web` now runs `tests/dev-proxy.spec.ts` before the production browser workflow. It covers GET/POST from both selected development origins, foreign origins, and trusted/foreign POST requests carrying Expect100Continue.

Read-only checks against the real running Vite/backend confirmed trusted GET `/api/state` returns 200 and foreign GET returns 403. The original PowerShell POST request shape was sent to the non-mutating, unsupported POST `/api/state`: before the fix it returned origin rejection 403; after the fix it returned expected method rejection 405. The same foreign POST remains 403. No workspace was created or switched by these diagnostics. The controller owns the positive real POST create check after its active workshop job.

## Fresh verification

- `npm run typecheck`: exit 0.
- `npm run build:web`: exit 0, Vite 7.3.7, after navigation integration.
- `npm run test:web`: exit 0, both proxy regression and full production-CSP workflow, including delayed-create race and hierarchy checks.
- `git diff --check` on owned paths: exit 0.
- Fresh desktop/mobile screenshots visually inspected after hierarchy integration: readable controls, hierarchy, identity and properties; no horizontal overflow at 390 px.

Model navigation's actual-engine tests and strict model typecheck are recorded by its owning task. No backend, launcher, README or model files are part of this UI fix commit. No further production bundle rebuild was performed after the controller began its live workshop acceptance run.
