# BIMvsCloud distance heat maps

The user requested integration after reviewing the proposed scan-to-BIM gradient and reverse model-surface view. Implement both in the existing native workspace, using Champeon's viewer as a behavioral reference, with an independent implementation. Existing That Open geometry, comparison jobs, GUID identities and immutable finding/run provenance remain authoritative.

## Behavior

Show a visible Heat map panel below the viewport, enabled after a confirmed comparison. Offer Off, Scan → BIM and BIM → compared scan sample. Scan mode colours the stored measured points by their exact unsigned point-to-triangle distances. Use green through the colour tolerance, yellow at twice tolerance and red at four times tolerance, with a labelled millimetre legend. The editable colour tolerance changes presentation only; show the saved run tolerance separately. Statistics report measured sample count and within-colour-tolerance fraction, never full-scan coverage.

Reverse mode splits the canonical project-metre analysis triangles along their longest edge until every patch edge is at most the selected spacing (default 300 mm). Each patch receives the exact nearest **compared run sample point** distance at its centroid, calculated with a worker-owned spatial tree. It does not use nearest model vertices. Clearly label this as sampled proximity/support, not missing-element detection or surface-area coverage. Retain per-patch element identity. User may increase spacing if the 500,000-patch safety limit is exceeded; do not silently truncate or coarsen. Actual workshop verification showed that the reference's 150 mm exceeds this browser budget with our tessellation, so the initial default is explicitly coarser.

## Ownership and persistence

All reverse computation runs in a local dedicated browser worker, cancelled/terminated on run/runtime/settings replacement, unmount and errors. No new backend data format or cloud services. Reopening uses saved measured points and the persisted analysis mesh to regenerate this derived visualization on demand. Colour changes reuse the computed support data. A later result cannot overwrite a replacement runtime/run.

The runtime owns disposable surface geometry/materials. Surface patches inherit layer visibility, clipping and element isolation; picking returns the original model-version/GUID. They never replace or mutate canonical analysis buffers or stored results. When disabled, restore the model and current category/selection display. Preserve existing runtime cleanup guarantees. Render coordinates remain a preview, with Float64 computation and the documented large-coordinate GPU limitations.

## Acceptance

Known 0/10/40 mm fixtures, shifted coordinates and exhaustive nearest-point checks prove the reverse computation; subdivision, identity and budget errors are tested. Real browser checks prove gradient/control availability, scan and model modes, colour edits without job/result changes, clipping/isolation/picking, worker errors/retry, replacement cleanup and production CSP. A real workshop saved run is exercised and screenshots inspected. No reference data, statistics or unlicensed source code is copied into BIMvsCloud.
