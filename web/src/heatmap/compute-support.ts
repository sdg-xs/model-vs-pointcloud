import type { SupportMesh, SurfaceSupport } from './surface-support';
export function computeSupport(mesh:SupportMesh,points:Float64Array,spacingM:number,signal:AbortSignal):Promise<SurfaceSupport> {
  return new Promise((resolve,reject)=>{
    if(signal.aborted){reject(new DOMException('Heat map cancelled','AbortError'));return;}
    const worker=new Worker('/heatmap-worker.js',{type:'module'});
    const finish=()=>{signal.removeEventListener('abort',abort);worker.terminate();};
    const abort=()=>{finish();reject(new DOMException('Heat map cancelled','AbortError'));};
    signal.addEventListener('abort',abort,{once:true});
    worker.onmessage=({data})=>{finish();data.error?reject(Error(data.error)):resolve(data.result);};
    worker.onerror=(event)=>{event.preventDefault();finish();reject(Error('Distance map worker failed. Try again or increase surface spacing.'));};
    try {worker.postMessage({mesh,points,spacingM});} catch(error){finish();reject(error);}
  });
}
