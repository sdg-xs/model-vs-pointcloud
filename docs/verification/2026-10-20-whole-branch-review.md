# Independent whole-branch review — 2026-10-20

Reviewed migration baseline `e4541c1` through `368b3f1`, then independently reviewed corrective commit `097b7a8`, including the native React workspace, That Open model pipeline, uploaded artifact service, comparison/findings contracts, Vite proxy, launcher and final documentation. Read the project instructions, approved design and implementation plan. This review made no implementation changes.

## Decision

Approved after correction: the one Important lifecycle defect below was fixed in `097b7a8` and independently rechecked. No unresolved Critical, Important or Minor findings.

## Resolved Important finding: failed initialization after Fragments load leaked its resources

Location: `web/src/model/index.ts:291` (also initial `fit()` at line 349); caller: `web/src/workspace/ModelViewport.tsx:35`.

The initialization cleanup catch ends at line 290, before the asynchronous geometry/GUID/navigation-ID queries and initial camera fit. If any of those operations rejects after the model has loaded, `loadModel()` rejects without returning its runtime. The React caller can show the error but cannot dispose resources it never received. The canvas, WebGL renderer/controls and Fragments worker remain alive; failures after frame/observer setup additionally leave those running. Reopening or switching project cannot clean these unreachable resources, so repeated failed opens accumulate workers/canvases and can exhaust browser resources.

Confirmed using the real fixture, Fragments engine and Chrome with an in-memory esbuild fault injection immediately before the first post-load ID query. After successful preparation the baseline was zero live workers and zero canvases; rejecting the post-load query left one live worker and one canvas. No repository implementation file was modified for this check.

Required correction: retain initialization ownership until the runtime is successfully returned. A shared idempotent cleanup path should cover every initialization rejection, including ID queries, initial resize/render and initial fit, as well as normal runtime disposal. Add a targeted rejection-after-load regression which asserts zero retained workers/canvases and successful retry.

Resolution: `097b7a8` widens initialization ownership through the complete runtime return and shares idempotent disposal between failed initialization and normal shutdown. Independently inspected the whitespace-insensitive implementation/test diff and repeated a real-engine Chrome fault injection at a later post-load local-ID query: the original error was preserved and worker/canvas counts stayed at zero. The fix agent's complete model suite passed, including five injected failures covering geometry IDs, both GUID calls, local IDs and initial camera fit, with zero worker/canvas/observer/animation-frame deltas; typecheck and diff checks also passed. Earlier rendering and double-dispose behavior remain covered by that suite.

## Other review conclusions

- The mesh contract consistently uses typed-array scalar counts, with separate vertex/triangle counts. Full-resolution extraction applies occurrence placement and the Y-up-to-project-Z-up matrix once; render clipping, isolation and LOD do not supply analysis geometry.
- The placement correction hashes the reviewed upstream source and rejects unknown bytes. Independently exercised the actual installed source and a one-character mutation: reviewed correction succeeded and unknown source was rejected.
- Upload staging validates sizes, hashes, finite coordinates, indices and GUID tables before publication; expected project/model/scan/alignment versions are checked again after staging. Model/scan replacement clears active results and advances alignment. Findings creation additionally requires the reviewed active run identity; historical review edits preserve their original run identity.
- New runs record model/source/derived-scan hashes, converter settings, element inventory and accepted alignment. Reopen checks source and derived artifacts rather than reconverting IFC. Legacy projects keep their original workflow/provenance.
- The current saved workshop proof and published mesh have matching hash `ce97e3626ee8d882b9ffeb29b42abc11f74a78d7b15aa319f738cc1895b63b3b`; the earlier research-table digest was stale evidence and was corrected by the root agent. No current nondeterministic geometry or identity collision was demonstrated. Per-run artifact hashes preserve exact byte provenance separately from source/settings model identity.
- Native hosting retains same-origin asset/API loading, local workers/WASM, `frame-ancestors 'none'` and WASM-specific evaluation permission. The Vite proxy only rewrites the selected local frontend origins. The launcher selects native production assets by default and documents the legacy fallback. Hosted Rayfin/Entra/OneLake and multi-user authorization remain explicitly separate.
- GPU point previews retain Float32 precision, and large-coordinate render-origin work remains a documented production limitation; persisted analysis coordinates remain Float64.

## Verification scope

Inspected the five plan review cases against implementation and existing real-engine/browser/backend regressions. Reviewed the latest angle-preserving focus and immediate resize paint changes and their pixel assertions. Independently ran the focused failure-path browser reproduction, precision-patch acceptance/rejection checks, and `git diff --check e4541c1 HEAD` (clean). Did not repeat the already completed full backend/browser/build suites or modify the original IFC/E57 sources.
