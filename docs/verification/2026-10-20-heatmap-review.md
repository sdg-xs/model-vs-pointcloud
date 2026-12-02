# Independent heat map change review

Reviewed the uncommitted heat map changes against `42ab22c`, the heat map design/specification and implementation plan. The earlier model pipeline was outside this review except where the new surface renderer integrates with it.

## Findings

- **Critical:** none found.
- **Important, resolved during review:** the legend originally placed its four labels at evenly spaced positions although the green/yellow colour stops represent 25%/50% of the displayed distance range. This mislabeled the intermediate colours. `web/src/styles.css:706` now positions the ticks at 0%, 25%, 50%, 100%, matching `heatColour` and the ramp. Browser assertions now check those intermediate tick positions.
- **Minor:** none requiring a change found.

No remaining material issue was identified in exact nearest compared-point queries, longest-edge subdivision, the explicit patch budget, saved sample provenance, worker termination, stale response guards, surface resource disposal, GUID picking, clipping/isolation or restoration of the underlying model materials. The later App change that hides the unmeasured preview during scan heat maps and permits measured points in the Scan preset was also inspected.

## Evidence and limits

Independently ran `npm run test:heatmap` and `npm run typecheck`; both exited successfully. Reviewed the model and production browser test additions for clipping, hidden-layer picking, GUID identity, unchanged canonical coordinates, worker crash/retry, cancellation and sample/result immutability. The implementation owner runs those browser tests and the actual workshop workflow; this review does not independently claim their results.

The reverse result remains explicitly sampled proximity to immutable compared-run points, not surface coverage or missing-element detection. Float64 calculations and local surface render anchors preserve useful project-coordinate precision within the documented GPU limits.

## Final delta review

Inspected the explicit change of default spacing from 150 mm to 300 mm in the pure helper, React hook, specification and README. This is consistent with the reported workshop exceeding the patch cap at 150 mm; finer user-selected spacing and the hard failure at 500,000 patches remain available. There is no silent adaptive coarsening. No new finding results from this adjustment.

Reviewed the browser test's corrected million-coordinate fixture points, the Scan-preset green/yellow pixel assertion, and the legend position assertions. The fixture now places its saved measured points in the model's actual coordinate frame, making the visibility assertion useful. Independently reran `npm run test:heatmap` and `npm run typecheck` after these final changes; both exited 0. The owner reports the final browser and real-workshop checks passed; those remain owner-executed evidence, including the 228,834 patches at the explicitly displayed 300 mm spacing.
