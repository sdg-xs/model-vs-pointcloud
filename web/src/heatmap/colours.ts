export type ColourRange = { min: number; max: number };

export function heatColour(distanceMm: number, range: ColourRange): number[] {
  if (!Number.isFinite(range.min) || !Number.isFinite(range.max) || range.min < 0 ||
      range.max <= range.min || !Number.isFinite(range.max - range.min))
    throw Error('Colour range must have finite nonnegative bounds with maximum above minimum');
  if (!Number.isFinite(distanceMm) || distanceMm < 0) throw Error('Distance must be finite and nonnegative');
  const stops = [[.02,.38,.27],[.06,.73,.50],[.98,.80,.08],[.94,.20,.22]];
  const ratio = Math.max(0, Math.min(4, (distanceMm - range.min) / (range.max - range.min) * 4));
  const segment = ratio <= 1 ? 0 : ratio <= 2 ? 1 : 2;
  const fraction = Math.min(1, segment === 2 ? (ratio-2)/2 : ratio-segment);
  return stops[segment].map((v,i)=>v+(stops[segment+1][i]-v)*fraction);
}
export function heatColours(distancesMm: ArrayLike<number>, range: ColourRange, repeat = 1): Float32Array {
  const colours = new Float32Array(distancesMm.length * 3 * repeat);
  for (let i=0;i<distancesMm.length;i++) {
    // Three.js vertex colours use linear-light RGB; the legend uses sRGB.
    const rgb = heatColour(distancesMm[i],range).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
    for(let j=0;j<repeat;j++)colours.set(rgb,(i*repeat+j)*3);
  }
  return colours;
}
