import type { Results } from "../api/contracts";
import type { ModelSelection, ModelManifest } from "../model/contracts";
export function ModelInspector({
  manifest,
  selection,
  properties,
  results,
  onSelect,
  onFocus,
  onIsolate,
}: {
  manifest: ModelManifest | null;
  selection: ModelSelection | null;
  properties: unknown;
  results: Results | null;
  onSelect: (guid: string) => void;
  onFocus: () => void;
  onIsolate: () => void;
}) {
  const element =
    manifest?.elements.findIndex((e) => e.guid === selection?.guid) ?? -1;
  const sampleIndices =
    results?.element_indices.flatMap((n, i) => (n === element ? [i] : [])) ??
    [];
  const accepted = sampleIndices.filter((i) => !results!.suspect[i]).length;
  return (
    <section className="panel inspector">
      <h2>Model inspector</h2>
      {manifest ? (
        <>
          <small>
            {manifest.counts.elements.toLocaleString()} elements |{" "}
            {manifest.counts.triangles.toLocaleString()} triangles
          </small>
          <label>
            Element
            <select
              aria-label="Model element"
              value={selection?.guid || ""}
              onChange={(e) => onSelect(e.target.value)}
            >
              <option value="">Select an element</option>
              {manifest.elements.map((e) => (
                <option key={e.guid} value={e.guid}>
                  {e.type} | {e.name || e.guid}
                </option>
              ))}
            </select>
          </label>
          {selection && (
            <>
              <div className="identity">
                <strong>{selection.guid}</strong>
                <small>Model version {selection.modelVersionId}</small>
              </div>
              <div className="button-row">
                <button onClick={onFocus}>Focus</button>
                <button onClick={onIsolate}>Isolate</button>
              </div>
              {results && (
                <p className="sample-summary">
                  Sampled proximity: {accepted} / {sampleIndices.length} within
                  tolerance
                  {sampleIndices.length > 0 && (
                    <>
                      {" "}
                      ({((100 * accepted) / sampleIndices.length).toFixed(1)}%)
                    </>
                  )}
                </p>
              )}
              <div className="properties">
                <dl>
                  {properties && typeof properties === "object"
                    ? Object.entries(properties)
                        .filter(([key]) => key !== "_localId")
                        .map(([key, value]) => (
                          <div key={key}>
                            <dt>
                              {key === "_category"
                                ? "IFC class"
                                : key === "_guid"
                                  ? "IFC GUID"
                                  : key.replace(/^_+/, "")}
                            </dt>
                            <dd>
                              {typeof value === "object" &&
                              value !== null &&
                              "value" in value
                                ? String(value.value)
                                : typeof value === "string"
                                  ? value
                                  : JSON.stringify(value)}
                            </dd>
                          </div>
                        ))
                    : "Loading properties..."}
                </dl>
              </div>
            </>
          )}
          {manifest.warnings.length > 0 && (
            <details>
              <summary>Import warnings ({manifest.warnings.length})</summary>
              {manifest.warnings.map((w, i) => (
                <p key={i}>{w}</p>
              ))}
            </details>
          )}
        </>
      ) : (
        <p className="muted">Element identity and properties appear here.</p>
      )}
    </section>
  );
}
