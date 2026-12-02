import { buildSurfaceSupport } from './surface-support';
self.onmessage = ({data}) => {
  try {
    const result=buildSurfaceSupport(data.mesh,data.points,{spacingM:data.spacingM});
    self.postMessage({result},{transfer:[result.positions.buffer,result.distancesMm.buffer,result.elementIndices.buffer]});
  } catch(error) {
    self.postMessage({error:error instanceof Error?error.message:String(error)});
  }
};
