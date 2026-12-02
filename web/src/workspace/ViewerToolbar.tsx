import { useEffect, useRef, useState, type ReactNode } from "react";
import { EyeIcon } from "./EyeIcon";

export type CameraPreset = "perspective" | "isometric" | "top" | "front" | "side" | "interior";
export type DisplayPreset = "Model" | "Scan" | "Overlay";
type Menu = "views" | "display" | null;

const views: [CameraPreset, string][] = [
  ["perspective", "Perspective"], ["isometric", "Isometric"], ["top", "Top"],
  ["front", "Front"], ["side", "Side"], ["interior", "Interior"],
];

const icon = (path: ReactNode) => <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor"
  strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{path}</svg>;
const icons = {
  fit: icon(<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />),
  views: icon(<><path d="M12 3 4 7.5v9L12 21l8-4.5v-9z" /><path d="M4 7.5 12 12l8-4.5M12 12v9" /></>),
  display: icon(<><path d="m12 3 9 5-9 5-9-5z" /><path d="m3 13 9 5 9-5" /></>),
  section: icon(<><path d="m3 7 9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10" /><path d="M12 2v10" strokeDasharray="2 2" /></>),
  distance: icon(<><path d="M4 20V4h16v16z" /><path d="M7 17h2m2-4h2m2-4h2" /><path d="m7 7 10 10" /></>),
};

export function ViewerToolbar(p: {
  enabled: boolean;
  display: DisplayPreset | null;
  onDisplay: (d: DisplayPreset) => void;
  category: boolean;
  onCategory: (on: boolean) => void;
  splat: { count?: number; loading?: boolean } | null;
  scanPointCount: number | null;
  scanLoading: boolean;
  splatVisible: boolean;
  onSplatVisible: (on: boolean) => void;
  distanceMapAvailable: boolean;
  distanceMapEnabled: boolean;
  onToggleDistanceMap: () => void;
  sectionEnabled: boolean;
  onToggleSection: () => void;
  onPreset: (preset: CameraPreset) => void;
  onFit: () => void;
  onShowAll: () => void;
}) {
  const [menu, setMenu] = useState<Menu>(null);
  const [preset, setPreset] = useState<CameraPreset>("perspective");
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const outside = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setMenu(null);
    const escape = (e: KeyboardEvent) => e.key === "Escape" && setMenu(null);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [menu]);

  const tool = (id: Exclude<Menu, null>, label: string, glyph: ReactNode, active = false) =>
    <button className="tool" aria-label={label} aria-haspopup="true" aria-expanded={menu === id}
      data-active={active || undefined} disabled={!p.enabled} title={label}
      onClick={() => setMenu(m => m === id ? null : id)}>
      {glyph}<span>{label} ▴</span>
    </button>;

  return <div className="viewer-toolbar" role="toolbar" aria-label="Viewer controls" ref={root}>
    <button className="tool" aria-label="Fit" title="Fit to view (F)" disabled={!p.enabled} onClick={p.onFit}>
      {icons.fit}<span>Fit</span>
    </button>
    <div className="tool-anchor">
      {tool("views", "Views", icons.views)}
      {menu === "views" && <div className="flyout" role="menu" aria-label="Camera views">
        {views.map(([value, label]) => <button key={value} role="menuitemradio" aria-checked={preset === value}
          onClick={() => { setPreset(value); p.onPreset(value); setMenu(null); }}>{label}</button>)}
      </div>}
    </div>
    <button className="tool" aria-label="Show all" title="Show all hidden or isolated objects" disabled={!p.enabled} onClick={p.onShowAll}>
      <EyeIcon /><span>Show all</span>
    </button>
    <span className="tool-divider" />
    <div className="segmented" role="group" aria-label="Display preset">
      {(["Model", "Scan", "Overlay"] as const).map(d => <button key={d} aria-pressed={p.display === d} onClick={() => p.onDisplay(d)}>{d}</button>)}
    </div>
    <button className="tool" aria-label="Distance map" aria-pressed={p.distanceMapEnabled}
      disabled={!p.distanceMapAvailable} data-active={p.distanceMapEnabled || undefined}
      title={p.distanceMapAvailable ? "Toggle distance map" : "Run a comparison to enable the distance map"}
      onClick={() => { setMenu(null); p.onToggleDistanceMap(); }}>
      {icons.distance}<span>Distance map</span>
    </button>
    <div className="tool-anchor">
      {tool("display", "Display", icons.display, p.category)}
      {menu === "display" && <div className="flyout" aria-label="Display options">
        {(p.scanLoading || p.scanPointCount !== null) && <p role="status">
          {p.scanLoading ? "Loading scan points..." : `Scan points ${p.scanPointCount?.toLocaleString()}`}
        </p>}
        {p.splat && <label className="check" title="Gaussian splats from the open point cloud">
          <input aria-label="Show Gaussian splats" type="checkbox" checked={p.splatVisible}
            disabled={!p.splat.count} onChange={e => p.onSplatVisible(e.target.checked)} />
          {p.splat.loading ? "Loading splats..." : `Splats ${p.splat.count!.toLocaleString()}`}
        </label>}
        <label className="check">
          <input type="checkbox" checked={p.category} onChange={e => p.onCategory(e.target.checked)} />
          Category colours
        </label>
      </div>}
    </div>
    <span className="tool-divider" />
    <button className="tool" aria-pressed={p.sectionEnabled} data-active={p.sectionEnabled || undefined}
      disabled={!p.enabled} title="Toggle six-sided section box" onClick={() => { setMenu(null); p.onToggleSection(); }}>
      {icons.section}<span>Section box</span>
    </button>
  </div>;
}
