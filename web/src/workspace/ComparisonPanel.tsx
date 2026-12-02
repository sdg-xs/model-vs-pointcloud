import type { Results } from "../api/contracts";
import type { useHeatmap } from "./useHeatmap";
export function ComparisonPanel({
  ready,
  busy,
  engineUnavailable,
  engineOutdated,
  results,
  progress,
  heatmap,
  onCompare,
}: {
  ready: boolean;
  busy: boolean;
  engineUnavailable: boolean;
  engineOutdated: boolean;
  results: Results | null;
  progress: string | null;
  heatmap: ReturnType<typeof useHeatmap>;
  onCompare: () => void;
}) {
  return (
    <section className="panel comparison-panel" aria-label="Comparison settings">
      <h2>Compare geometry</h2>
      <div>
        <span className="colour-range-title">Colour range (mm)</span>
        <div className="colour-range-fields">
          <label>Min<input aria-label="Minimum colour range (mm)" type="number" min="0" step="any"
            value={heatmap.colourMin} onChange={e => heatmap.setColourMin(e.target.value)} /></label>
          <label>Max<input aria-label="Maximum colour range (mm)" type="number" min="0" step="any"
            value={heatmap.colourMax} onChange={e => heatmap.setColourMax(e.target.value)} /></label>
        </div>
      </div>
      {!heatmap.range && <p className="comparison-warning" role="alert">Enter a nonnegative minimum and a finite maximum greater than the minimum. The distance map is hidden until the range is valid.</p>}
      {!ready && (
        <p className="comparison-warning">{engineUnavailable ? "Build the CCCoreLib worker before comparing." : engineOutdated ? "Restart the application service to enable full-point C2M comparison." : "Upload both files and lock the checked scan placement in Review to compare."}</p>
      )}
      <button
        className="primary full"
        disabled={!ready || busy}
        onClick={onCompare}
      >
        Run comparison
      </button>
      {progress && <p className="comparison-progress" role="status" aria-label="Comparison progress">{progress}</p>}
      {results?.sampling && <small className="comparison-result">
        Last comparison: {results.sample_count.toLocaleString()} measured from {results.sampling.region_count.toLocaleString()} valid points in the comparison scope.
        {results.sampling.capacity_limited
          ? ` The estimated ${results.sampling.limiting_resource} budget limited this voxel sample.`
          : results.sampling.mode === "full" ? " All eligible points were included." : " All occupied voxels at the selected size were included."}
      </small>}
    </section>
  );
}
