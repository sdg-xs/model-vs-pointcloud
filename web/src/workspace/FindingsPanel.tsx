import { useEffect, useState } from "react";
import type { Finding, Results } from "../api/contracts";
export function FindingsPanel({
  results,
  findings,
  busy,
  onSave,
  onSelect,
  onExport,
}: {
  results: Results | null;
  findings: Finding[];
  busy: boolean;
  onSave: (finding: Finding) => void;
  onSelect: (index: number) => void;
  onExport: (includeAll: boolean) => void;
}) {
  const [includeAll, setIncludeAll] = useState(false);
  const [index, setIndex] = useState(0),
    [notes, setNotes] = useState("");
  const sampleIndex = results?.sample_indices[index] ?? index;
  const existing = findings.find(
    (f) => f.sample_index === sampleIndex && (!f.run_id || f.run_id === results?.id),
  );
  const distances = Array.from(results?.distances_mm ?? []);
  const stats = distances.length ? distances.reduce((s, value) => ({
    min: Math.min(s.min, value), max: Math.max(s.max, value), sum: s.sum + value,
  }), {min: Infinity, max: -Infinity, sum: 0}) : null;
  const bins = results ? distances.reduce((counts, value) => {
    const ratio = value / results.tolerance_mm;
    counts[ratio <= 1 ? 0 : ratio <= 2 ? 1 : ratio <= 4 ? 2 : 3]++;
    return counts;
  }, [0, 0, 0, 0]) : null;
  useEffect(() => {
    setNotes(existing?.notes ?? "");
  }, [existing?.id, existing?.notes, index, results?.id]);
  useEffect(() => {
    setIndex(0);
  }, [results?.id]);
  return (
    <section className="panel findings">
      <div className="section-heading">
        <h2>Review findings</h2>
        <button
          disabled={(!results && !findings.length) || busy}
          onClick={() => onExport(includeAll)}
        >
          Export CSV
        </button>
      </div>
      {(results || findings.length > 0) && (
        <label className="check">
          <input
            type="checkbox"
            checked={includeAll}
            onChange={(e) => setIncludeAll(e.target.checked)}
          />{" "}
          Include all review states in export
        </label>
      )}
      {results ? (
        <>
          <div className="run-summary">
            <strong>
              {Array.from(results.suspect).filter(Boolean).length} displayed outside tolerance
            </strong>
            <span>
              {results.display_count.toLocaleString()} displayed of {results.sample_count.toLocaleString()} measured points |{" "}
              {results.tolerance_mm} mm tolerance
            </span>
            <small>Run {results.id}</small>
            <small>Engine: {results.engine?.name ?? "BIMvsCloud (legacy)"}</small>
            {stats && <small>Min {stats.min.toFixed(2)} | Mean {(stats.sum / distances.length).toFixed(2)} | Max {stats.max.toFixed(2)} mm</small>}
            {bins && <small>Distance distribution (relative to run tolerance): ≤1× {bins[0]} | 1–2× {bins[1]} | 2–4× {bins[2]} | &gt;4× {bins[3]}</small>}
          </div>
          <label>
            Measured sample
            <select
              aria-label="Measured sample"
              value={index}
              onChange={(e) => {
                const i = +e.target.value;
                setIndex(i);
                onSelect(results.sample_indices[i]);
              }}
            >
              {Array.from({ length: results.display_count }, (_, i) => (
                <option key={i} value={i}>
                  #{i + 1} | {results.distances_mm[i].toFixed(1)} mm{" "}
                  {results.suspect[i] ? " |  Suspect" : ""}
                </option>
              ))}
            </select>
          </label>
          <div className="evidence">
            <strong>{results.distances_mm[index]?.toFixed(2)} mm</strong>
            <span>Distance to exact model surface</span>
            <small>
              Project position:{" "}
              {Array.from(results.points.slice(index * 3, index * 3 + 3), n => n.toFixed(3)).join(", ")} m
            </small>
            {results.attribution_ambiguous?.[index]
              ? <small>Closest point is on a triangle boundary; element attribution is unresolved.</small>
              : results.engine && <small>Element attribution is engine-selected, not proof of unique ownership.</small>}
          </div>
          <label>
            Review notes
            <textarea
              aria-label="Review notes"
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </label>
          <p className="muted">State: {existing?.state ?? "unreviewed"}</p>
          <div className="button-row">
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                onSave({
                  ...existing,
                  run_id: results.id,
                  sample_index: sampleIndex,
                  state: "confirmed",
                  notes,
                })
              }
            >
              Confirm finding
            </button>
            <button
              disabled={busy}
              onClick={() =>
                onSave({
                  ...existing,
                  run_id: results.id,
                  sample_index: index,
                  state: "dismissed",
                  notes,
                })
              }
            >
              Dismiss finding
            </button>
          </div>
        </>
      ) : (
        <p className="muted">
          Run a comparison to inspect measured evidence and save your review.
        </p>
      )}
      {findings.length > 0 && (
        <details open={!results}>
          <summary>Saved reviews ({findings.length})</summary>
          {findings.map((f) => (
            <HistoricalReview
              key={f.id}
              finding={f}
              busy={busy}
              onSave={onSave}
            />
          ))}
        </details>
      )}
    </section>
  );
}

function HistoricalReview({
  finding,
  busy,
  onSave,
}: {
  finding: Finding;
  busy: boolean;
  onSave: (f: Finding) => void;
}) {
  const [notes, setNotes] = useState(finding.notes);
  useEffect(() => setNotes(finding.notes), [finding.notes]);
  return (
    <article className="saved-review">
      <strong>
        {finding.guid || "Measured sample " + (finding.sample_index + 1)}
      </strong>
      <small>
        Run {finding.run_id} | {finding.distance_mm?.toFixed(2)} mm |{" "}
        {finding.state}
      </small>
      <small>
        Model version {finding.modelVersionId ?? "Legacy converter"}
      </small>
      <label>
        Saved review notes
        <textarea
          aria-label={`Saved review notes ${finding.id}`}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </label>
      <div className="button-row">
        <button
          disabled={busy}
          onClick={() => onSave({ ...finding, notes, state: "confirmed" })}
        >
          Confirm saved review
        </button>
        <button
          disabled={busy}
          onClick={() => onSave({ ...finding, notes, state: "dismissed" })}
        >
          Dismiss saved review
        </button>
      </div>
    </article>
  );
}
