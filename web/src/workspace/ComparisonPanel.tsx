import { useEffect, useState } from "react";
import type { Results } from "../api/contracts";
import type { useHeatmap } from "./useHeatmap";
export function ComparisonPanel({
  ready,
  busy,
  engineUnavailable,
  engineDetail = null,
  engineOutdated,
  voxelRequest = 0,
  results,
  progress,
  heatmap,
  onCompare,
  comparisonReady = true,
}: {
  ready: boolean;
  busy: boolean;
  engineUnavailable: boolean;
  engineDetail?: string | null;
  engineOutdated: boolean;
  /** Incremented by the error banner to switch the form to voxel sampling. */
  voxelRequest?: number;
  results: Results | null;
  progress: string | null;
  heatmap: ReturnType<typeof useHeatmap>;
  onCompare: (voxelMm: number | null) => void;
  comparisonReady?: boolean;
}) {
  const [samplingMode, setSamplingMode] = useState<"full" | "voxel">(voxelRequest ? "voxel" : "full");
  const [voxelSize, setVoxelSize] = useState("15");
  useEffect(() => {
    if (voxelRequest) setSamplingMode("voxel");
  }, [voxelRequest]);
  const parsedVoxelSize = Number(voxelSize);
  const validVoxelSize = voxelSize.trim() !== "" && Number.isFinite(parsedVoxelSize) && parsedVoxelSize > 0;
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
        <p className="comparison-warning">{engineUnavailable ? engineDetail || "The comparison engine is unavailable. Restart the development server (npm run dev) to build it." : engineOutdated ? "Restart the application service to enable full-point C2M comparison." : "Upload both files and lock the checked scan placement in Review to compare."}</p>
      )}
      <label>
        Scan sampling
        <select aria-label="Scan sampling" value={samplingMode}
          onChange={event => setSamplingMode(event.target.value as "full" | "voxel")}>
          <option value="full">Full resolution — all eligible points</option>
          <option value="voxel">Voxel sample — one point per occupied voxel</option>
        </select>
      </label>
      {samplingMode === "voxel" && <>
        <label>
          Voxel size (mm)
          <input aria-label="Comparison voxel size (mm)" type="number" min="0.1" step="any"
            value={voxelSize} onChange={event => setVoxelSize(event.target.value)} />
        </label>
        <small>Only scan points are sampled. Each retained point is still measured against the exact model triangles.</small>
        {!validVoxelSize && <p className="comparison-warning" role="alert">Enter a finite voxel size greater than zero.</p>}
      </>}
      <button
        className="primary full"
        disabled={!ready || busy || !comparisonReady || (samplingMode === "voxel" && !validVoxelSize)}
        onClick={() => onCompare(samplingMode === "voxel" ? parsedVoxelSize : null)}
      >
        Run comparison
      </button>
      {progress && <p className="comparison-progress" role="status" aria-label="Comparison progress">{progress}</p>}
      {results?.sampling && <small className="comparison-result">
        Last comparison: {results.sample_count.toLocaleString()} measured from {results.sampling.region_count.toLocaleString()} valid points in the comparison scope.
        {results.display_count < results.sample_count && ` Showing ${results.display_count.toLocaleString()} evenly spaced points in the viewer.`}
        {results.sampling.capacity_limited
          ? ` The estimated ${results.sampling.limiting_resource} budget limited this voxel sample.`
          : results.sampling.mode === "full" ? " All eligible points were included." : " All occupied voxels at the selected size were included."}
      </small>}
    </section>
  );
}
