# Native That Open workspace verification — 2026-10-20

Branch: `feat/thatopen-web-workspace`. Migration baseline: `e4541c1`. The first milestone implements native React/Vite/Tailwind projects, browser uploads, That Open conversion and saved Fragments, scan comparison, reviewed findings and CSV export. Rayfin/Entra/OneLake hosting remains a separate milestone.

## Checks and observed results

| Check | Result |
| --- | --- |
| `.venv/Scripts/python.exe -m pytest -q` | 49 passed after the integrated scalar-buffer-count regression fix |
| `npm run typecheck` | Passed |
| `npm run build:web` | Passed; workers, WASM and fonts bundled locally |
| `npm run test:model` | Passed with the real engine: units, placed/reused geometry, million-metre coordinates, exact triangle distances, identity/integrity, cached reopen, navigation, cancellation/disposal, display invariance, focus and resize pixels |
| `npm run test:web` | Passed against production CSP: uploads, rendering, alignment gate, findings/export/reopen, races, cancellation, worker failure and responsive layout; real Vite proxy trusted/foreign-origin checks passed |
| Development client contract tests | Passed during service integration/review |
| Legacy build, IFC and UI smoke | Passed; actual `start.ps1 -Legacy` served the retained interface |
| Default `start.ps1` | Built and served native assets at loopback port 8765 |
| Actual workshop browser workflow | Passed through the real service; no page errors or external runtime requests |

The browser verification used installed Chrome with SwiftShader and reduced animation frequency for functional automation. These are functional results, not hardware performance benchmarks. Desktop and 430-pixel mobile screenshots were inspected after the final focus/resize fixes; both show rendered model geometry without horizontal overflow.

## Real uploaded workshop

The original IFC and E57 were supplied through browser file inputs, rather than filesystem project shortcuts. The test created workspace `d3d5e0b5-5fe4-4f5d-9760-6372a3656cf8` and exercised conversion/publication, scan decoding, explicit alignment confirmation, comparison, measured-sample GUID/property lookup, finding save/review, CSV export and reopen. A later service restart and reopen with the IFC import worker blocked succeeded using persisted Fragments.

| Source | Bytes | SHA-256, unchanged after verification |
| --- | ---: | --- |
| workshop IFC | 1,306,585 | `c72026b3359c2996d6824fc2d254d205c8ed6f688db0fdbf292d1351eb8c5334` |
| workshop E57 | 246,742,016 | `07c48b8649db1941c20658fc76d4c87366b40cd02ccda43bd3c08152cd4decd3` |

That Open retained 30 represented elements across nine classes, 61,044 vertices and 38,640 triangles, with no represented-geometry warnings. Browser import took approximately 2.389 seconds in this run. Source units were millimetres; persisted geometry uses project metres, Z up. Model version: `cdec5570f52411969b287033d6d2cf15b07b68d615345b3bab3133162caa8c14`.

| Published artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| Fragments | 283,683 | `4fb9f9906bfebbea599e9ff7779cc9c3ace4f033b380af79103dbce5731de293` |
| Analysis mesh | 2,083,296 | `ce97e3626ee8d882b9ffeb29b42abc11f74a78d7b15aa319f738cc1895b63b3b` |

The E57 reader accepted 8,772,682 points across two stations and retained a bounded 250,000-point analysis sample. Run `962efdae-0e22-4c85-a701-372b628ece45` compared 5,000 sampled points at a provisional 20 mm tolerance against exact full-resolution model triangles. It reported 807 suspected samples; the recorded computation duration was 4.771 seconds. This does not establish survey accuracy, missing elements, coverage or construction progress. Scan upload/decode and reload timings were not reliably isolated and are not reported as benchmarks.

The exported sample referenced GUID `2TKReRhhnTdeYpeh0lMeX2`, the matching model version and run. Its measured distance was 94.18 mm. The test review explicitly says it is development validation, was dismissed, and remains preserved with historical provenance. Alignment was reset to **unconfirmed**, leaving no active comparison. These states survived reopening.

## Design decisions and practical limits

- Fragments 3.4.8, components 3.4.9, web-ifc 0.0.77 and Three.js 0.182.0 are pinned from actual compatibility testing. The declared-compatible web-ifc 0.0.78 failed conversion in the tested package combination.
- A narrow build-time Fragments placement-precision patch asserts the upstream source hash and fails closed on package changes. It leaves installed packages untouched. The patch ID and tessellation/coordinate settings participate in model identity; upgrades require the geometry proof again. See [pipeline evidence](../research/thatopen-model-pipeline.md).
- Mesh buffer `count` denotes typed-array scalar length. Positions contain three Float64 scalars per vertex; indices contain three Uint32 scalars per triangle. An integration regression now exercises the actual producer layout through service validation.
- Uploads stage and validate artifacts before atomic publication. New findings bind to the exact run; source, derived scan and run-result integrity are checked. Legacy projects retain their original converter/run provenance.
- The local adapter permits one active project/job and binds to loopback. Source/derived model limits are 256 MiB each; E57 defaults to 1 GiB. These limits do not bound peak memory: browser conversion builds full arrays, and scan import decodes a station in memory. Very large datasets need a separate streaming/origin design.
- Only explicit supported SI project length units are accepted. Display clipping, isolation and LOD leave analysis geometry and sample scope unchanged. GPU preview precision does not define measured coordinates.
- The retained legacy launcher remains available for migration fallback. No merge, push, public deployment or cloud service provisioning is included.

## Final review correction

The independent whole-branch review found one initialization failure-path leak: errors after Fragments loaded could reject before the caller received a disposable runtime. Commit `097b7a8` retains ownership through complete initialization and shares an idempotent disposer with normal shutdown. A real-browser regression first reproduced one leaked worker, then passed five injected failure stages (geometry IDs, both GUID lookups, local IDs and initial camera fit). It verifies original errors and zero retained workers, canvases, observers and animation frames, followed by successful loading. The full model suite and typecheck passed; production build, native browser suite and actual cached-workshop reopen also passed after the correction.

Detailed local automation outputs/screenshots remain under ignored `.hemyrso/`; original survey files and generated workspace data are not committed. Independent task reviews covered the model, service and UI; see the [whole-branch review](2026-10-20-whole-branch-review.md) for the final decision.
