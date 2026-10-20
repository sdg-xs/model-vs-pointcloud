import type { Results } from '../api/contracts';
import type { useHeatmap } from './useHeatmap';
export function HeatmapPanel({heatmap:h,results,onView}:{heatmap:ReturnType<typeof useHeatmap>;results:Results|null;onView:(view:string)=>void}) {
  const tolerance=Number.isFinite(h.colourTolerance)&&h.colourTolerance>0?h.colourTolerance:20;
  const within=results?.distances_mm.filter(d=>d<=tolerance).length??0;
  return <section className="heatmap-panel panel" aria-label="Distance heat map">
    <div className="heatmap-heading"><h2>Distance heat map</h2><label className="check">
      <input type="checkbox" aria-label="Enable heat map" checked={h.enabled} disabled={!results}
        onChange={e=>{h.setEnabled(e.target.checked);if(e.target.checked)onView(h.direction==='model'?'Model':'Overlay');}}/>Enable heat map
    </label></div>
    {!results?<p>Confirm alignment and run a comparison to view the heat map.</p>:<>
      <div className="heatmap-controls">
        <label>Direction<select aria-label="Heat map direction" value={h.direction} disabled={!h.enabled}
          onChange={e=>{h.setDirection(e.target.value);onView(e.target.value==='model'?'Model':'Overlay');}}>
          <option value="scan">Scan → BIM surfaces</option><option value="model">BIM → compared scan sample</option>
        </select></label>
        <label>Colour tolerance (mm)<input aria-label="Colour tolerance (mm)" type="number" min="0.1" step="1"
          disabled={!h.enabled} value={h.colourTolerance} onChange={e=>h.setColourTolerance(+e.target.value)}/></label>
        {h.direction==='model'&&<label>Surface spacing (mm)<input aria-label="Surface spacing (mm)" type="number" min="10" max="5000" step="50"
          value={h.spacingMm} disabled={!h.enabled} onChange={e=>h.setSpacingMm(+e.target.value)}/></label>}
      </div>
      {h.enabled&&<>
        <div className="heatmap-legend" role="img" aria-label="Heat map distance legend">
          <div className="heatmap-ramp"/><div className="heatmap-ticks"><span>0</span><span>{tolerance} mm</span><span>{tolerance*2} mm</span><span>≥ {tolerance*4} mm</span></div>
        </div>
        {h.direction==='scan'?<p>{within.toLocaleString()} / {results.sample_count.toLocaleString()} measured samples within colour tolerance ({(within/results.sample_count*100).toFixed(1)}%). Exact unsigned point-to-triangle distance.</p>:
          <p>Distance from model patch centres to the <strong>compared scan sample</strong> ({results.sample_count.toLocaleString()} points). {h.busy?'Computing sampled surface support…':h.support?`${h.support.distancesMm.length.toLocaleString()} surface patches · maximum edge ${h.support.spacingM*1000} mm.`:''} This is sampled proximity, not surface coverage or missing-element detection.</p>}
      </>}
      <p className="heatmap-scope">Saved comparison tolerance: {results.tolerance_mm} mm. Colour controls change presentation only; measurements and finding states stay unchanged.</p>
      {h.error&&<div className="heatmap-error" role="alert">{h.error} <button onClick={h.retry}>Retry heat map</button></div>}
    </>}
  </section>;
}
