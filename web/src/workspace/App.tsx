import { useEffect, useState } from "react";
import { useWorkspace } from "./useWorkspace";
import { ModelViewport } from "./ModelViewport";
import { ProjectPanel } from "./ProjectPanel";
import { SectionControls } from "./SectionControls";
import { ViewerToolbar, type DisplayPreset } from "./ViewerToolbar";
import { ScanPlacementPanel } from "./ScanPlacementPanel";
import { ComparisonPanel } from "./ComparisonPanel";
import { ErrorBanner } from "./ErrorBanner";
import { DistanceScale } from './HeatmapPanel';
import { useHeatmap } from './useHeatmap';
import type { UploadKind } from "../api/contracts";
export function App() {
  const w = useWorkspace();
  const p = w.state?.project;
  const heatmap=useHeatmap(w.runtime,w.scanDragging ? null : w.results);
  const [preset, setPreset] = useState<DisplayPreset>("Overlay"),
    [overrides, setOverrides] = useState<Record<string, boolean>>({}),
    [category, setCategory] = useState(false),
    [tab, setTab] = useState("Review"),
    [voxelRequest, setVoxelRequest] = useState(0);
  const [pendingScanId, setPendingScanId] = useState<string | null>(null);
  const [splat, setSplat] = useState<{ count?: number; loading?: boolean } | null>(null),
    [splatVisible, setSplatVisible] = useState(true);
  const [sectionEnabled, setSectionEnabled] = useState(false);
  const sectionKey = w.assets
    ? `${w.assets.manifest.projectId}:${w.assets.manifest.modelVersionId}`
    : "";
  useEffect(() => setSectionEnabled(false), [sectionKey]);
  useEffect(() => setPendingScanId(null), [p?.id]);
  const attempt = (task: Promise<unknown> | undefined) =>
    void task?.catch((e) => w.setError(e.message));
  const scanArtifact = p?.scan_summary && p.scan_asset?.artifact.artifactId;
  useEffect(() => {
    setSplat(null);
    const runtime = w.runtime;
    if (!runtime) return;
    let active = true;
    setSplat(scanArtifact ? { loading: true } : null);
    runtime.setSplat(null)
      .then(async () => {
        if (!active || !w.scanSource) return null;
        return runtime.setSplat(new File([w.scanSource], "site-scan.ply"));
      })
      .then((r) => active && r && setSplat({ count: r.count }))
      .catch((e) => {
        if (!active) return;
        setSplat(null);
        w.setError(`Gaussian splats could not load. ${e.message}`);
      });
    return () => {
      active = false;
    };
  }, [w.runtime, scanArtifact, w.scanSource]);
  useEffect(() => {
    if (scanArtifact && !w.scanSource)
      setSplat(w.scanLoading ? { loading: true } : null);
  }, [scanArtifact, w.scanSource, w.scanLoading]);
  const keys = {
    model: `${p?.id}:model:${p?.model_assets?.manifest.modelVersionId}`,
    scan: `${p?.id}:scan:${p?.scan_asset?.scanVersionId}`,
  };
  const modelVisible = overrides[keys.model] ?? (preset !== "Scan");
  const scanVisible = overrides[keys.scan] ?? (preset !== "Model");
  const display = modelVisible ? (scanVisible ? "Overlay" : "Model") : (scanVisible ? "Scan" : null);
  const toggleVisible = (kind: UploadKind) => {
    const visible = kind === "model" ? modelVisible : scanVisible;
    setOverrides(previous => ({...previous, [keys[kind]]: !visible}));
  };
  const setDisplay = (value: DisplayPreset) => {
    setPreset(value);
    setOverrides({});
  };
  const showSplat = !!splat?.count && splatVisible && scanVisible &&
    !(heatmap.enabled && !!w.results && heatmap.direction === "scan");
  const showDistanceScale = !!w.results && !w.scanDragging && heatmap.enabled &&
    !!heatmap.range &&
    (heatmap.direction === "scan" ? scanVisible : modelVisible && !!heatmap.support && !heatmap.busy);
  useEffect(() => {
    w.runtime?.setDisplay({
      model: modelVisible,
      scan: scanVisible && !showSplat && !(heatmap.enabled && !!w.results && heatmap.direction === 'scan'),
      results: scanVisible && ((heatmap.enabled && heatmap.direction === 'scan') || (modelVisible && !showSplat)),
      splat: showSplat,
    });
  }, [w.runtime, modelVisible, scanVisible, heatmap.enabled, heatmap.direction, w.results, showSplat]);
  useEffect(() => {
    attempt(w.runtime?.setCategoryColors(category));
  }, [w.runtime, category]);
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
  useEffect(() => {
    if (tab !== "Review" || !both || !w.runtime) {
      w.clearScanSelection();
    } else if (!w.scanSelected && w.scanPicking && (p?.alignment.confirmed || !scanVisible)) {
      w.clearScanSelection();
    } else if (w.scanReady && !w.busy && !w.scanSelected && !w.scanPicking &&
      !p?.alignment.confirmed && scanVisible) {
      w.selectScan();
    }
  }, [tab, both, scanVisible, p?.id, p?.scan_asset?.scanVersionId,
    p?.alignment.confirmed, w.runtime, w.scanReady, w.busy, w.scanSelected, w.scanPicking]);
  useEffect(() => {
    if (pendingScanId && tab === "Review" && both && w.runtime && w.scanReady && !w.busy &&
      pendingScanId === p?.scan_asset?.scanVersionId) {
      w.selectScanFromList();
      setPendingScanId(null);
    }
  }, [pendingScanId, tab, both, p?.scan_asset?.scanVersionId, w.runtime, w.scanReady, w.busy]);
  useEffect(() => {
    if (w.scanSelected && w.runtime) {
      w.runtime.setScanTool(!p?.alignment.confirmed && scanVisible ? w.scanTool : null);
    }
  }, [w.runtime, w.scanSelected, w.scanTool, p?.alignment.confirmed, scanVisible]);
  return (
    <>
        <main>
          <aside className="project-column">
            <h1 className="sr-only">{p?.name || "Model & site review"}</h1>
            <ProjectPanel
              projects={w.projects}
              projectId={p?.id || ""}
              busy={w.busy}
              onOpen={w.open}
              onCreate={w.create}
              onDelete={w.remove}
              onModel={w.model}
              onScan={w.scan}
              uploads={p?.uploads}
              visible={{model: modelVisible, scan: scanVisible}}
              viewerReady={!!w.runtime}
              onToggleVisible={toggleVisible}
              onActivateUpload={(kind, id) => {
                if (kind === "scan") setPendingScanId(null);
                void w.activateUpload(kind, id);
              }}
              onDeleteUploads={w.deleteUploads}
              error={w.error}
              uploading={w.uploading}
              onCancelUpload={w.cancel}
            />
          </aside>
          <section className="viewer-column">
            <div className="viewer-stage">
              <ModelViewport
                assets={w.assets}
                onRuntime={w.setRuntime}
                onError={w.setError}
              />
              {w.scanLoading && <div className="scan-loading" role="status">Loading full scan points...</div>}
              <div className="viewer-tool-panels">
                {w.assets && <SectionControls
                  key={sectionKey}
                  enabled={sectionEnabled} paused={w.scanSelected && !p?.alignment.confirmed && scanVisible}
                  runtime={w.runtime} onError={w.setError} onEdit={w.clearScanSelection} />}
                {w.scanSelected && tab === "Review" &&
                  <div className="section-panel segmented" role="group" aria-label="Scan placement tools">
                    {(["Move", "Rotate"] as const).map(tool => <button key={tool} type="button"
                      aria-label={`${tool} scan`} aria-pressed={!p?.alignment.confirmed && scanVisible && w.scanTool === tool}
                      disabled={w.busy || !!p?.alignment.confirmed || !scanVisible}
                      onClick={() => w.setScanTool(tool)}>{tool}</button>)}
                    {(p?.alignment.confirmed || !scanVisible) && <span className="scan-tool-hint">
                      {p?.alignment.confirmed ? "Unlock the scan to edit." : "Show the scan to edit."}
                    </span>}
                  </div>}
              </div>
              <ViewerToolbar
                enabled={!!w.runtime}
                display={display}
                onDisplay={setDisplay}
                category={category}
                onCategory={setCategory}
                splat={splat}
                scanPointCount={w.scanPointCount}
                scanLoading={w.scanLoading}
                splatVisible={splatVisible}
                scanVisible={scanVisible}
                scanHeatmap={heatmap.enabled && !!w.results && heatmap.direction === "scan"}
                onSplatVisible={(on) => {
                  setSplatVisible(on);
                  if (on && heatmap.enabled && w.results && heatmap.direction === "scan")
                    heatmap.setEnabled(false);
                }}
                distanceMapAvailable={!!w.results && !!w.runtime}
                distanceMapEnabled={heatmap.enabled && !!w.results}
                onToggleDistanceMap={() => {
                  const enabled = !heatmap.enabled;
                  heatmap.setEnabled(enabled);
                  if (enabled) setDisplay(heatmap.direction === "model" ? "Model" : "Overlay");
                }}
                sectionEnabled={sectionEnabled}
                onToggleSection={() => setSectionEnabled(value => !value)}
                onPreset={(preset) => attempt(w.runtime?.preset(preset))}
                onFit={() => attempt(w.runtime?.fit())}
                onShowAll={() => { setOverrides({}); attempt(w.runtime?.isolate(null)); }}
              />
              {showDistanceScale && heatmap.range && <DistanceScale range={heatmap.range}/>}
            </div>
            <footer className="viewer-footer">
              <span>PROJECT METRES | Z UP</span>
              <span>Left drag look | Right drag pan | Middle drag orbit | Scroll zoom | W/S forward | A/D strafe | Q/E up/down | Shift faster</span>
            </footer>
          </section>
          <aside className="inspector-column" aria-label="Review workspace">
            <div className="workflow-status">
              <p role="status" aria-label="Project status">{w.status}</p>
            </div>
            <div className="workflow-tabs">
              {["Review", "Compare"].map((t) => (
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
              {tab === "Compare" ? (
                <>
                  <ComparisonPanel
                    heatmap={heatmap}
                    ready={both && !!p?.alignment.confirmed && !!w.state?.measurementEngine?.available && !!w.state.measurementEngine.fullScanC2M}
                    engineUnavailable={w.state?.measurementEngine?.available === false}
                    engineDetail={w.state?.measurementEngine?.detail ?? null}
                    voxelRequest={voxelRequest}
                    engineOutdated={!!w.state && w.state.measurementEngine?.fullScanC2M !== true}
                    results={w.results}
                    busy={w.busy}
                    progress={w.comparisonProgress}
                    onCompare={w.compare}
                  />
                </>
              ) : (
                <ScanPlacementPanel
                  scans={(p?.uploads.scan ?? []).map(scan => scan.active ? {...scan, locked: !!p?.alignment.confirmed} : scan)}
                  selectedId={w.scanSelected ? p?.scan_asset?.scanVersionId ?? null : pendingScanId}
                  available={both}
                  busy={w.busy}
                  onSelect={scan => {
                    w.clearScanSelection();
                    setPendingScanId(scan.id);
                    if (!scan.active) void w.activateUpload("scan", scan.id).then(ok => {
                      if (!ok) setPendingScanId(current => current === scan.id ? null : current);
                    });
                  }}
                  onLock={locked => {
                    w.clearScanSelection();
                    if (locked) w.unlock();
                    else w.confirm();
                  }}
                />
              )}
            </div>
            {w.results && heatmap.error && <div className="heatmap-notice" role="alert">
              Distance map: {heatmap.error} <button onClick={heatmap.retry}>Retry distance map</button>
            </div>}
            {w.results && heatmap.enabled && !heatmap.range && tab !== "Compare" && <div className="heatmap-notice" role="alert">
              Distance map hidden: invalid colour range. <button onClick={() => setTab("Compare")}>Distance map settings</button>
            </div>}
            {w.errorInfo && (
              <ErrorBanner info={w.errorInfo} onDismiss={w.dismissError} onAction={action => {
                switch (action) {
                  case "reconnect": w.reconnect(); break;
                  case "reload-scan": w.reloadScan(); break;
                  case "reload-results": w.reloadResults(); break;
                  case "use-voxel": setVoxelRequest(value => value + 1); w.dismissError(); setTab("Compare"); break;
                  case "retry-compare": if (!w.retryComparison()) w.dismissError(); setTab("Compare"); break;
                  case "compare-settings": w.dismissError(); setTab("Compare"); break;
                }
              }} />
            )}
          </aside>
        </main>
    </>
  );
}
