# Task 3 review-fix report

Addressed both independent review findings without rebuilding Task 3 or changing the frozen model asset contract.

- P1: DevelopmentClient preserves caller run_id on new finding creation. Uploaded workspaces require an explicit currently active run; a second comparison invalidates an older review even when model, scan and alignment identities are unchanged. Legacy creation remains compatible. Historical finding PATCH remains valid using current expected versions, including after alignment reset.
- P2: Every new workspace derived NPZ now has persisted SHA-256, byte length and array shape/dtype inventory. Scan decoding validates finite float XYZ points and metadata counts before publication. Reopen and comparison validate decoded scan bytes and counts; comparison checks again before publishing. Run NPZ bytes and result array counts/element identities are checked on retrieval and reopen. Run provenance captures decodedScan digest plus decoded geometry array metadata and decoder/settings identity.
- Added named readArtifact(artifactId: string): Promise<Blob> export, with encoded same-origin artifact URL and HTTP error rejection. Model agent consumed this boundary.

## Evidence

- Initial baseline full suite: 39 passed / 1 polling timeout at first upload/comparison (scan-first). Isolated rerun: passed in 2.82 s. This is not attributed to contention without stack evidence; later full runs had no timeout, so no timeout setting was changed.
- RED: four focused review regressions failed against previous implementation: missing reviewed run accepted, changed decoded scan accepted on reopen and comparison, and changed result NPZ not rejected through controlled API response.
- GREEN: same four focused cases passed. Additional regressions cover same-asset/alignment second-run rejection, historical PATCH after alignment reset, decoded shape/count/nonfinite rejection, restored metadata count mismatch, and decoded geometry provenance.
- Final `./.venv/Scripts/python.exe -m pytest -q`: 48 passed, one existing Starlette TestClient deprecation warning, 11.46 s. Previous 40 tests preserved; eight new cases.
- `./node_modules/.bin/tsx.cmd web/src/api/development-client.test.ts`: DevelopmentClient contract checks passed. Missing readArtifact export was separately observed RED before implementation.
- `./node_modules/.bin/tsc.cmd --noEmit --lib es2022,dom --module esnext --moduleResolution bundler --target es2022 web/src/api/contracts.ts web/src/api/development-client.ts`: exit 0.
- `git diff --check` on owned backend/API/test files: exit 0.

Development upload workspaces written before this fix without derived NPZ identity metadata are rejected on restore rather than silently trusting unverifiable cached points. Legacy local-path projects retain their existing read behavior. Browser interoperability and integrated acceptance remain owned by controller/UI/model tasks.
