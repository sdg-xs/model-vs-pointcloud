import { useState } from "react";
export type Pair = { scan: number[]; model: number[] };
export function AlignmentPanel({
  available,
  confirmed,
  busy,
  onSolve,
  onReset,
  onConfirm,
}: {
  available: boolean;
  confirmed: boolean;
  busy: boolean;
  onSolve: (pairs: Pair[]) => void;
  onReset: () => void;
  onConfirm: () => void;
}) {
  const [values, setValues] = useState(
    Array.from({ length: 3 }, () => Array(6).fill("0")),
  );
  return (
    <section className="panel">
      <h2>
        Alignment{" "}
        <span className={confirmed ? "badge good" : "badge"}>
          {confirmed ? "Confirmed" : "Unconfirmed"}
        </span>
      </h2>
      <p className="muted">
        Three non-collinear point pairs in project metres. Check the overlay
        before confirming.
      </p>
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
          disabled={!available || busy}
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
        <button disabled={!available || busy} onClick={onReset}>
          Reset
        </button>
        <button
          className="primary"
          disabled={!available || busy || confirmed}
          onClick={onConfirm}
        >
          Confirm alignment
        </button>
      </div>
    </section>
  );
}
