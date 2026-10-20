import type { Results } from "../api/contracts";
import { useEffect, useState } from "react";
import type { ModelSelection, ModelManifest, NavigationNode } from "../model/contracts";
export function ModelInspector({
  manifest,
  selection,
  properties,
  results,
  navigation,
  onSelect,
  onFocus,
  onIsolate,
}: {
  manifest: ModelManifest | null;
  selection: ModelSelection | null;
  properties: unknown;
  results: Results | null;
  navigation: NavigationNode | null;
  onSelect: (guid: string) => void;
  onFocus: () => void;
  onIsolate: () => void;
}) {
  const [query, setQuery] = useState("");
  useEffect(() => setQuery(""), [manifest?.modelVersionId]);
  const tree = navigation && filterTree(navigation, query.trim().toLowerCase());
  const selectedNode = navigation && findNode(navigation, selection?.guid);
  const renderable = selectedNode?.renderable ?? manifest?.elements.some((e) => e.guid === selection?.guid);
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
            Search model
            <input aria-label="Search model by name, class or GUID" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Name, IFC class or GUID" />
          </label>
          {tree ? <ul className="model-tree" role="tree" aria-label="IFC spatial hierarchy">
            <NavigationBranch key={manifest.modelVersionId} node={tree} selected={selection?.guid} searching={!!query.trim()} onSelect={onSelect} />
          </ul> : <p className="muted">{navigation ? "No matching model items." : "Loading model hierarchy..."}</p>}
          {selection && (
            <>
              <div className="identity">
                <strong>{selection.guid}</strong>
                <small>Model version {selection.modelVersionId}</small>
              </div>
              <div className="button-row">
                <button disabled={!renderable} onClick={onFocus}>Focus</button>
                <button disabled={!renderable} onClick={onIsolate}>Isolate</button>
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

function findNode(node: NavigationNode, guid?: string): NavigationNode | undefined {
  if (node.guid === guid) return node;
  for (const child of node.children) {
    const match = findNode(child, guid);
    if (match) return match;
  }
}
function filterTree(node: NavigationNode, query: string): NavigationNode | null {
  if (!query || `${node.name} ${node.type} ${node.guid}`.toLowerCase().includes(query)) return node;
  const children = node.children.map((child) => filterTree(child, query)).filter((child): child is NavigationNode => !!child);
  return children.length ? { ...node, children } : null;
}
function NavigationBranch({ node, selected, searching, onSelect }: {
  node: NavigationNode; selected?: string; searching: boolean; onSelect: (guid: string) => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const open = searching || expanded;
  return <li role="treeitem" aria-selected={selected === node.guid} aria-expanded={node.children.length ? open : undefined}>
    <div className="tree-row">
      {node.children.length > 0 && <button className="tree-toggle" aria-label={`${open ? "Collapse" : "Expand"} ${node.name || node.type}`} onClick={() => setExpanded(!expanded)}>{open ? "−" : "+"}</button>}
      <button className="tree-select" title={node.guid} onClick={() => onSelect(node.guid)}><small>{node.type}</small><span>{node.name || node.guid}</span></button>
    </div>
    {node.children.length > 0 && open && <ul role="group">{node.children.map((child) => <NavigationBranch key={child.guid} node={child} selected={selected} searching={searching} onSelect={onSelect} />)}</ul>}
  </li>;
}
