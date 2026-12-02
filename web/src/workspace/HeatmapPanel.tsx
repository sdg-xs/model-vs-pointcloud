import { heatColour } from '../heatmap/colours';
import type { ColourRange } from '../heatmap/colours';

const formatDistance = (value: number) =>
  value !== 0 && (value >= 1e6 || value < .001)
    ? value.toExponential(3)
    : Number(value.toPrecision(6)).toLocaleString();

export function DistanceScale({range}: {range: ColourRange}) {
  const stops = [0, .25, .5, 1].map(fraction => {
    const colour = heatColour(range.min + (range.max-range.min)*fraction, range).map(value => Math.round(value * 255));
    return `rgb(${colour.join(', ')}) ${fraction * 100}%`;
  });
  const label = (fraction: number) => formatDistance(range.min + (range.max-range.min)*fraction);
  return <div className="distance-scale" role="img"
    aria-label={`Unsigned distance scale in millimetres, from ${label(0)} to ${label(1)} and above`}>
    <div className="distance-scale-ramp" style={{background: `linear-gradient(to right, ${stops.join(', ')})`}} />
    <div className="distance-scale-labels">
      <span>{label(0)}</span><span>{label(.25)} mm</span><span>{label(.5)} mm</span><span>≥ {label(1)} mm</span>
    </div>
  </div>;
}
