import { useState } from "react";
export type Pair = { scan: number[]; model: number[] };
export function AlignmentPanel({
  available,
  busy,
  locked,
  headerOffset,
  onSolve,
  onReset,
}: {
  available: boolean;
  busy: boolean;
  locked: boolean;
  headerOffset?: number[] | null;
  onSolve: (pairs: Pair[]) => void;
  onReset: () => void;
}) {
  const [values, setValues] = useState(
    Array.from({ length: 3 }, () => Array(6).fill("0")),
  );
  return (
    <details>
      <summary>Advanced alignment</summary>
      <p className="muted">
        Enter three non-collinear point pairs in project metres. Unlock the scan before making changes.
      </p>
      {headerOffset && (
        <p className="muted" data-testid="header-offset">
          Placed from the PLY header offset (
          {headerOffset.map((v) => v.toFixed(3)).join(", ")} m). Check the
          overlay before confirming.
        </p>
      )}
      <div className="pair-grid">
        <span>Scan X / Y / Z</span>
        <span>Model X / Y / Z</span>
        {values.map((row, i) => (
          <div className="pair-row" key={i}>
            {row.map((v, j) => (
              <input
                key={j}
                aria-label={`Pair ${i + 1} ${j < 3 ? "scan" : "model"} ${"XYZ"[j % 3]}`}
                type="number"
                step="any"
                disabled={locked || busy}
                value={v}
                onChange={(e) =>
                  setValues((old) =>
                    old.map((r, k) =>
                      k === i
                        ? r.map((x, l) => (l === j ? e.target.value : x))
                        : r,
                    ),
                  )
                }
              />
            ))}
          </div>
        ))}
      </div>
      <div className="button-row">
        <button
          disabled={!available || busy || locked}
          onClick={() =>
            onSolve(
              values.map((r) => ({
                scan: r.slice(0, 3).map(Number),
                model: r.slice(3).map(Number),
              })),
            )
          }
        >
          Solve pairs
        </button>
        <button disabled={!available || busy || locked} onClick={onReset}>
          Reset alignment
        </button>
      </div>
    </details>
  );
}
