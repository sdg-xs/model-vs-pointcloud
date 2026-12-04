import type { Results } from "../api/contracts";
import type { ModelSelection, ModelManifest } from "../model/contracts";

export function ModelInspector({ manifest, selection, properties, results, onFocus, onIsolate }: {
  manifest: ModelManifest | null;
  selection: ModelSelection | null;
  properties: unknown;
  results: Results | null;
  onFocus: () => void;
  onIsolate: () => void;
}) {
  const element = manifest?.elements.findIndex((e) => e.guid === selection?.guid) ?? -1;
  const samples = element < 0 ? [] : Array.from(results?.element_indices ?? []).flatMap((n, i) => n === element ? [i] : []);
  const accepted = samples.filter((i) => !results!.suspect[i]).length;
  return <section className="panel inspector" aria-label="Selected element">
    <h2>Selected element</h2>
    {!selection ? <p className="muted">Select a model element or finding to inspect its properties.</p> : <>
      <div className="identity"><strong>{selection.guid}</strong><small>Model version {selection.modelVersionId}</small></div>
      <div className="button-row">
        <button disabled={element < 0} onClick={onFocus}>Focus</button>
        <button disabled={element < 0} onClick={onIsolate}>Isolate</button>
      </div>
      {results && <p className="sample-summary">Displayed sample proximity: {accepted} / {samples.length} within tolerance
        {samples.length > 0 && ` (${(100 * accepted / samples.length).toFixed(1)}%)`}</p>}
      <div className="properties"><dl>
        {properties && typeof properties === "object"
          ? Object.entries(properties).filter(([key]) => key !== "_localId").map(([key, value]) => <div key={key}>
              <dt>{key === "_category" ? "IFC class" : key === "_guid" ? "IFC GUID" : key.replace(/^_+/, "")}</dt>
              <dd>{typeof value === "object" && value !== null && "value" in value
                ? String(value.value) : typeof value === "string" ? value : JSON.stringify(value)}</dd>
            </div>)
          : "Loading properties..."}
      </dl></div>
    </>}
    {!!manifest?.warnings.length && <details><summary>Import warnings ({manifest.warnings.length})</summary>
      {manifest.warnings.map((w, i) => <p key={i}>{w}</p>)}</details>}
  </section>;
}
