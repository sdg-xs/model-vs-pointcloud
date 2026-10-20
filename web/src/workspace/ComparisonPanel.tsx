import { useState } from "react";
export type ComparisonSettings = {
  tolerance_m: number;
  voxel_size_m: number;
  point_cap: number;
  region: { min: number[]; max: number[] } | null;
};
export function ComparisonPanel({
  ready,
  busy,
  onCompare,
}: {
  ready: boolean;
  busy: boolean;
  onCompare: (settings: ComparisonSettings) => void;
}) {
  const [tolerance, setTolerance] = useState(20),
    [cap, setCap] = useState(5000),
    [voxel, setVoxel] = useState(20),
    [scope, setScope] = useState(false),
    [bounds, setBounds] = useState(["0", "0", "0", "10", "10", "10"]);
  return (
    <section className="panel">
      <h2>Compare geometry</h2>
      <div className="field-row">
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
        <label>
          Point cap
          <input
            aria-label="Point cap"
            type="number"
            min="1"
            max="1000000"
            value={cap}
            onChange={(e) => setCap(+e.target.value)}
          />
        </label>
      </div>
      <label>
        Voxel size (mm)
        <input
          type="number"
          min="1"
          value={voxel}
          onChange={(e) => setVoxel(+e.target.value)}
        />
      </label>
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
      <button
        className="primary full"
        disabled={
          !ready ||
          busy ||
          !(tolerance > 0 && voxel > 0 && cap > 0) ||
          (scope &&
            bounds.some(
              (v, i) => !Number.isFinite(+v) || (i < 3 && +v >= +bounds[i + 3]),
            ))
        }
        onClick={() =>
          onCompare({
            tolerance_m: tolerance / 1000,
            voxel_size_m: voxel / 1000,
            point_cap: cap,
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
      {!ready && (
        <small>Upload both files and confirm alignment to compare.</small>
      )}
      <small>
        Display clipping and isolation never change the measurement scope.
      </small>
    </section>
  );
}
