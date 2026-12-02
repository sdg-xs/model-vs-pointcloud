import { useState } from "react";
import type { Results } from "../api/contracts";
export type ComparisonSettings = {
  tolerance_m: number;
  voxel_size_m: number | null;
  region: { min: number[]; max: number[] } | null;
};
export function ComparisonPanel({
  ready,
  busy,
  engineUnavailable,
  engineOutdated,
  results,
  onCompare,
}: {
  ready: boolean;
  busy: boolean;
  engineUnavailable: boolean;
  engineOutdated: boolean;
  results: Results | null;
  onCompare: (settings: ComparisonSettings) => void;
}) {
  const [tolerance, setTolerance] = useState(20),
    [voxel, setVoxel] = useState(20),
    [subsample, setSubsample] = useState(false),
    [scope, setScope] = useState(false),
    [bounds, setBounds] = useState(["0", "0", "0", "10", "10", "10"]);
  const invalid = !Number.isFinite(tolerance) || tolerance <= 0 ||
    (subsample && (!Number.isFinite(voxel) || voxel <= 0)) ||
    (scope && bounds.some((v, i) =>
      !v.trim() || !Number.isFinite(+v) || (i < 3 && +v >= +bounds[i + 3])));
  return (
    <section className="panel comparison-panel" aria-label="Comparison settings">
      <h2>Compare geometry</h2>
      <label>
        Tolerance (mm)
        <input
          aria-label="Tolerance (mm)"
          type="number"
          min="0.1"
          step="0.1"
          value={tolerance}
          onChange={(e) => setTolerance(+e.target.value)}
        />
      </label>
      <div className="comparison-options">
        <label className="check">
          <input type="checkbox" checked={subsample} onChange={(e) => setSubsample(e.target.checked)} />
          Use voxel subsampling
        </label>
        {subsample && <label>
          Voxel size (mm)
          <input
            type="number"
            min="1"
            value={voxel}
            onChange={(e) => setVoxel(+e.target.value)}
          />
        </label>}
        <label className="check">
          <input
            type="checkbox"
            checked={scope}
            onChange={(e) => setScope(e.target.checked)}
          />{" "}
          Limit measurement region
        </label>
        {scope && (
          <div className="bounds">
            {bounds.map((v, i) => (
              <label key={i}>
                {i < 3 ? "Min" : "Max"} {"XYZ"[i % 3]}
                <input
                  type="number"
                  step="any"
                  value={v}
                  onChange={(e) =>
                    setBounds((b) =>
                      b.map((x, j) => (i === j ? e.target.value : x)),
                    )
                  }
                />
              </label>
            ))}
          </div>
        )}
      </div>
      {!ready && (
        <p className="comparison-warning">{engineUnavailable ? "Build the CCCoreLib worker before comparing." : engineOutdated ? "Restart the application service to enable full-point C2M comparison." : "Upload both files and lock the checked scan placement in Review to compare."}</p>
      )}
      {ready && invalid && <p className="comparison-warning">Enter positive finite settings and valid measurement bounds.</p>}
      <button
        className="primary full"
        disabled={
          !ready ||
          busy ||
          invalid
        }
        onClick={() =>
          onCompare({
            tolerance_m: tolerance / 1000,
            voxel_size_m: subsample ? voxel / 1000 : null,
            region: scope
              ? {
                  min: bounds.slice(0, 3).map(Number),
                  max: bounds.slice(3).map(Number),
                }
              : null,
          })
        }
      >
        Run comparison
      </button>
      {results?.sampling && <small className="comparison-result">
        Last comparison: {results.sample_count.toLocaleString()} measured from {results.sampling.region_count.toLocaleString()} valid points in the selected region.
        {results.sampling.capacity_limited
          ? ` The estimated ${results.sampling.limiting_resource} budget limited the voxel sample; increase voxel size or narrow the region for fuller coverage.`
          : results.sampling.mode === "full" ? " All eligible points were included." : " All occupied voxels at the selected size were included."}
      </small>}
      <small>CCCoreLib compares all valid points in the selected region unless voxel subsampling is enabled. Large runs require sufficient memory and disk space.</small>
      <details className="comparison-details">
        <summary>Measurement details</summary>
        <p>Display clipping and isolation never change the measurement scope.</p>
      </details>
    </section>
  );
}
