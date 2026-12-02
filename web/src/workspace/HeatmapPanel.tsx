import { useMemo } from 'react';
import type { Results } from '../api/contracts';
import type { useHeatmap } from './useHeatmap';
import type { DisplayPreset } from './ViewerToolbar';
import { heatColour } from '../heatmap/colours';

const formatDistance = (value: number) =>
  value !== 0 && (value >= 1e6 || value < .001)
    ? value.toExponential(3)
    : Number(value.toPrecision(6)).toLocaleString();

export function DistanceScale({tolerance}: {tolerance: number}) {
  const stops = [0, 1, 2, 4].map(multiplier => {
    const colour = heatColour(multiplier, 1).map(value => Math.round(value * 255));
    return `rgb(${colour.join(', ')}) ${multiplier * 25}%`;
  });
  const label = (multiplier: number) => {
    const value = tolerance * multiplier;
    return Number.isFinite(value) ? formatDistance(value) : `${multiplier} × ${formatDistance(tolerance)}`;
  };
  return <div className="distance-scale" role="img"
    aria-label={`Unsigned distance scale in millimetres, from 0 to ${label(4)} and above`}>
    <div className="distance-scale-ramp" style={{background: `linear-gradient(to right, ${stops.join(', ')})`}} />
    <div className="distance-scale-labels">
      <span>0</span><span>{label(1)} mm</span><span>{label(2)} mm</span><span>≥ {label(4)} mm</span>
    </div>
  </div>;
}
export function HeatmapPanel({heatmap:h,results,onView}:{heatmap:ReturnType<typeof useHeatmap>;results:Results|null;onView:(view:DisplayPreset)=>void}) {
  const tolerance=Number.isFinite(h.colourTolerance)&&h.colourTolerance>0?h.colourTolerance:20;
  const within=useMemo(()=>{
    let count=0;
    for (const distance of results?.distances_mm ?? []) if (distance<=tolerance) count++;
    return count;
  },[results,tolerance]);
  const fullScan=results?.sampling?.mode==='full';
  return <section className="panel heatmap-panel" aria-label="Distance map controls">
    <h2>Distance map</h2>
    <label className="check">
      <input type="checkbox" aria-label="Enable distance map" checked={!!results && h.enabled} disabled={!results}
        onChange={e=>{h.setEnabled(e.target.checked);if(e.target.checked)onView(h.direction==='model'?'Model':'Overlay');}}/>Enable distance map
    </label>
    {!results?<p>Lock the scan placement and run a comparison to view the distance map.</p>:<>
      <div className="heatmap-controls">
        <label>Direction<select aria-label="Distance map direction" value={h.direction} disabled={!h.enabled}
          onChange={e=>{h.setDirection(e.target.value);onView(e.target.value==='model'?'Model':'Overlay');}}>
          <option value="scan">Scan → BIM surfaces</option><option value="model">BIM → compared scan {fullScan?'points':'sample'}</option>
        </select></label>
        <label>Colour tolerance (mm)<input aria-label="Colour tolerance (mm)" type="number" min="0.1" step="1"
          disabled={!h.enabled} value={h.colourTolerance} onChange={e=>h.setColourTolerance(+e.target.value)}/></label>
        {h.direction==='model'&&<label>Surface spacing (mm)<input aria-label="Surface spacing (mm)" type="number" min="10" max="5000" step="50"
          value={h.spacingMm} disabled={!h.enabled} onChange={e=>h.setSpacingMm(+e.target.value)}/></label>}
      </div>
      {h.enabled&&<>
        {h.direction==='scan'?<p className="distance-map-summary">{within.toLocaleString()} / {results.sample_count.toLocaleString()} measured {fullScan?'points':'samples'} within colour tolerance <strong>({(within/results.sample_count*100).toFixed(1)}%)</strong>. Exact unsigned point-to-triangle distance.</p>:
          <p className="distance-map-summary">Distance from model patch centres to the <strong>compared scan {fullScan?'points':'sample'}</strong> ({results.sample_count.toLocaleString()} points). {h.busy?'Computing sampled surface support…':h.support?`${h.support.distancesMm.length.toLocaleString()} surface patches · maximum edge ${h.support.spacingM*1000} mm.`:''} This is sampled proximity, not surface coverage or missing-element detection.</p>}
        {results.sampling?.capacity_limited && <p>The automatic {results.sampling.limiting_resource} budget limited this voxel sample; not every eligible voxel was measured.</p>}
      </>}
      <p className="heatmap-scope">Saved comparison tolerance: {results.tolerance_mm} mm. Colour controls change presentation only; measurements and finding states stay unchanged.</p>
      {h.error&&<div className="heatmap-error" role="alert">{h.error} <button onClick={h.retry}>Retry distance map</button></div>}
    </>}
  </section>;
}
