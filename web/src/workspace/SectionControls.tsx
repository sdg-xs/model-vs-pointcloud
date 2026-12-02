import { useEffect, useState } from "react";
import type { ModelRuntime, SectionTool } from "../model/contracts";

const tools: [SectionTool, string][] = [
  ["Resize", "Drag a face grip to resize the box"],
  ["Rotate", "Drag a ring to rotate freely; snaps near 90°"],
  ["Move", "Drag the box to move it in the view plane"],
];

export function SectionControls({ enabled, paused, runtime, onError, onEdit }: {
  enabled: boolean;
  paused: boolean;
  runtime: ModelRuntime | null;
  onError: (message: string) => void;
  onEdit: () => void;
}) {
  const [tool, setTool] = useState<SectionTool>("Resize");
  useEffect(() => {
    void runtime?.setSectionTool(enabled ? tool : null, !paused).catch(e => onError(e.message));
  }, [enabled, paused, tool, runtime, onError]);
  if (!enabled) return null;
  return <div className="section-panel segmented" role="group" aria-label="Section box tools">
    {tools.map(([name, hint]) => <button key={name} title={hint} aria-pressed={!paused && tool === name}
      onClick={() => { onEdit(); setTool(name); }}>{name}</button>)}
  </div>;
}
