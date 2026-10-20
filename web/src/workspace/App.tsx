import { useEffect, useState } from "react";
import { useWorkspace } from "./useWorkspace";
import { ModelViewport } from "./ModelViewport";
import { ProjectPanel } from "./ProjectPanel";
import { ModelInspector } from "./ModelInspector";
import { AlignmentPanel } from "./AlignmentPanel";
import { ComparisonPanel } from "./ComparisonPanel";
import { FindingsPanel } from "./FindingsPanel";
import { HeatmapPanel } from './HeatmapPanel';
import { useHeatmap } from './useHeatmap';
export function App() {
  const w = useWorkspace();
  const p = w.state?.project;
  const heatmap=useHeatmap(w.runtime,w.results);
  const [display, setDisplay] = useState("Overlay"),
    [category, setCategory] = useState(false),
    [clip, setClip] = useState(""),
    [tab, setTab] = useState("Review");
  const attempt = (task: Promise<unknown> | undefined) =>
    void task?.catch((e) => w.setError(e.message));
  useEffect(() => {
    w.runtime?.setDisplay({
      model: display !== "Scan",
      scan: display !== "Model" && !(heatmap.enabled && !!w.results && heatmap.direction === 'scan'),
      results: heatmap.enabled && heatmap.direction === 'scan' ? display !== 'Model' : display === "Overlay",
    });
    attempt(w.runtime?.setCategoryColors(category));
    attempt(w.runtime?.setClip(clip === "" ? null : Number(clip)));
  }, [w.runtime, display, category, clip, heatmap.enabled, heatmap.direction, w.results]);
  useEffect(() => {
    const fit = (e: KeyboardEvent) => {
      if (
        e.key.toLowerCase() === "f" &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !(
          e.target instanceof HTMLElement &&
          e.target.closest("input,textarea,select,[contenteditable]")
        )
      ) {
        e.preventDefault();
        attempt(w.runtime?.fit());
      }
    };
    window.addEventListener("keydown", fit);
    return () => window.removeEventListener("keydown", fit);
  }, [w.runtime]);
  const both = !!p?.model_assets && !!p.scan_asset && p.status === "ready";
  return (
    <div className="app-shell">
      <nav className="brand-rail" aria-label="HEMY workspace">
        <a className="brand" href="/" aria-label="HEMY home">
          HEMY<span>360</span>
        </a>
        <span className="rail-label">WORKSPACE</span>
        <div className="rail-active">
          <span aria-hidden="true">&#9638;</span> <span>Model review</span>
        </div>
        <div className="rail-bottom">
          DEVELOPMENT
          <br />
          <small>Local project storage</small>
        </div>
      </nav>
      <div className="workspace">
        <header>
          <div>
            <span className="eyebrow">BUILD WITH CONFIDENCE</span>
            <h1>{p?.name || "Model & site review"}</h1>
          </div>
          <div className="header-status">
            <i className={w.busy ? "working" : ""} />
            <span role="status">{w.status}</span>
            {w.uploading && <button onClick={w.cancel}>Cancel upload</button>}
            {p && !w.busy && (
              <button onClick={() => w.open(p.id)}>Reopen project</button>
            )}
          </div>
        </header>
        {w.error && (
          <div role="alert" className="error-banner">
            {w.error}
            <button onClick={() => w.setError("")}>Dismiss</button>
          </div>
        )}
        <main>
          <aside className="project-column">
            <ProjectPanel
              projects={w.projects}
              projectId={p?.id || ""}
              busy={w.busy}
              onOpen={w.open}
              onCreate={w.create}
              onModel={w.model}
              onScan={w.scan}
            />
            <div className="asset-status">
              <span>{p?.model_assets ? "Model saved" : "Model needed"}</span>
              <span>{p?.scan_asset ? "Scan saved" : "Scan needed"}</span>
            </div>
          </aside>
          <section className="viewer-column">
            <div className="viewer-toolbar">
              <div className="segmented" aria-label="Display preset">
                {["Model", "Scan", "Overlay"].map((d) => (
                  <button
                    key={d}
                    aria-pressed={display === d}
                    onClick={() => setDisplay(d)}
                  >
                    {d}
                  </button>
                ))}
              </div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={category}
                  onChange={(e) => setCategory(e.target.checked)}
                />
                Category colours
              </label>
              <select
                aria-label="Camera preset"
                defaultValue="perspective"
                onChange={(e) =>
                  attempt(
                    w.runtime?.preset(
                      e.target.value as
                        | "top"
                        | "front"
                        | "side"
                        | "perspective"
                        | "isometric"
                        | "interior",
                    ),
                  )
                }
              >
                <option value="perspective">Perspective</option>
                <option value="isometric">Isometric</option>
                <option value="top">Top</option>
                <option value="front">Front</option>
                <option value="side">Side</option>
                <option value="interior">Interior</option>
              </select>
              <button onClick={() => attempt(w.runtime?.fit())}>Fit | F</button>
              <button onClick={() => attempt(w.runtime?.isolate(null))}>
                Show all
              </button>
              <label className="clip-label">
                Z clip (m)
                <input
                  aria-label="Z clip (m)"
                  type="number"
                  step="any"
                  placeholder="Off"
                  value={clip}
                  onChange={(e) => setClip(e.target.value)}
                />
              </label>
            </div>
            <ModelViewport
              assets={w.assets}
              onRuntime={w.setRuntime}
              onSelection={w.selected}
              onError={w.setError}
            />
            <footer className="viewer-footer">
              <span>PROJECT METRES | Z UP</span>
              <span>Drag to orbit | Scroll to zoom | Click to inspect</span>
            </footer>
            <HeatmapPanel heatmap={heatmap} results={w.results} onView={setDisplay}/>
            <div className="workflow-tabs">
              {["Review", "Alignment", "Compare"].map((t) => (
                <button
                  key={t}
                  aria-pressed={tab === t}
                  onClick={() => setTab(t)}
                >
                  {t}
                </button>
              ))}
            </div>
            <div className="workflow-content">
              {tab === "Alignment" ? (
                <AlignmentPanel
                  available={both}
                  confirmed={!!p?.alignment.confirmed}
                  busy={w.busy}
                  onSolve={w.solve}
                  onReset={w.reset}
                  onConfirm={w.confirm}
                />
              ) : tab === "Compare" ? (
                <ComparisonPanel
                  ready={both && !!p?.alignment.confirmed}
                  busy={w.busy}
                  onCompare={w.compare}
                />
              ) : (
                <FindingsPanel
                  results={w.results}
                  findings={p?.findings ?? []}
                  busy={w.busy}
                  onSave={w.save}
                  onExport={w.exportCSV}
                  onSelect={(i) => {
                    const element =
                      w.assets?.manifest.elements[
                        w.results!.element_indices[i]
                      ];
                    if (element) {
                      attempt(w.runtime?.select(element.guid));
                      void w.selected({
                        projectId: p!.id,
                        modelVersionId: w.assets!.manifest.modelVersionId,
                        guid: element.guid,
                        point: w.results!.points[i],
                      });
                    }
                  }}
                />
              )}
            </div>
          </section>
          <aside className="inspector-column">
            <ModelInspector
              results={w.results}
              manifest={w.assets?.manifest ?? null}
              selection={w.selection}
              properties={w.properties}
              navigation={w.navigation}
              onSelect={(guid) => {
                if (!guid) return;
                attempt(w.runtime?.select(guid));
                void w.selected({
                  projectId: p!.id,
                  modelVersionId: w.assets!.manifest.modelVersionId,
                  guid,
                });
              }}
              onFocus={() => attempt(w.runtime?.focus(w.selection!.guid))}
              onIsolate={() => attempt(w.runtime?.isolate(w.selection!.guid))}
            />
            <div className="provenance">
              <strong>Traceable by design</strong>
              <p>
                Model version, IFC GUID, alignment revision and sampled scope
                stay linked to each comparison.
              </p>
              {p && (
                <small>
                  Alignment revision {p.alignment.revision} |{" "}
                  {p.alignment.confirmed
                    ? "confirmed"
                    : "confirmation required"}
                </small>
              )}
            </div>
          </aside>
        </main>
      </div>
    </div>
  );
}
