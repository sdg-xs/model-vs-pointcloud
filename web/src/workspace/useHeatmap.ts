import { useEffect, useRef, useState } from 'react';
import type { Results } from '../api/contracts';
import type { ModelRuntime } from '../model/contracts';
import { heatColours } from '../heatmap/colours';
import { computeSupport } from '../heatmap/compute-support';
import type { SurfaceSupport } from '../heatmap/surface-support';
export function useHeatmap(runtime:ModelRuntime|null,results:Results|null) {
  const [enabled,setEnabled]=useState(true),[direction,setDirection]=useState('scan');
  const [colourTolerance,setColourTolerance]=useState(20),[spacingMm,setSpacingMm]=useState(300);
  const [retry,setRetry]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [support,setSupport]=useState<{runtime:ModelRuntime;results:Results;spacing:number;data:SurfaceSupport}|null>(null);
  const cached=useRef(support);
  const key=results?.id;
  useEffect(()=>{setColourTolerance(results?.tolerance_mm ?? 20);setError('');},[key]);
  const validTolerance=Number.isFinite(colourTolerance)&&colourTolerance>0;
  const validSpacing=Number.isFinite(spacingMm)&&spacingMm>=10&&spacingMm<=5000;
  useEffect(()=>{
    if(!runtime||!results||!enabled||direction!=='model'){setBusy(false);return;}
    if(!validSpacing){setBusy(false);setError('Surface spacing must be between 10 and 5000 mm');return;}
    setError('');
    const existing=cached.current;
    if(existing?.runtime===runtime&&existing.results===results&&existing.spacing===spacingMm){setSupport(existing);setBusy(false);return;}
    let active=true;
    const controller=new AbortController();
    setBusy(true);setError('');setSupport(null);
    void computeSupport(runtime.getAnalysisMesh(),new Float64Array(results.points.flat()),spacingMm/1000,controller.signal)
      .then(data=>{
        if(!active)return;
        const next={runtime,results,spacing:spacingMm,data};cached.current=next;setSupport(next);
      })
      .catch(e=>{if(active&&e.name!=='AbortError')setError(e.message);})
      .finally(()=>{if(active)setBusy(false);});
    return()=>{active=false;controller.abort();};
  },[runtime,results,enabled,direction,spacingMm,validSpacing,retry]);
  useEffect(()=>{
    if(!runtime)return;
    try {
      runtime.setResults(results && !(enabled&&direction==='model') ? {
        positions:new Float64Array(results.points.flat()),
        colors:enabled&&validTolerance ? heatColours(results.distances_mm,colourTolerance) :
          new Float32Array(results.suspect.flatMap(s=>s?[1,.25,.2]:[.1,.75,.6])),
      }:null);
      runtime.setSurfaceHeatmap(enabled&&direction==='model'&&validTolerance&&support?.runtime===runtime&&support.results===results&&support.spacing===spacingMm ? support.data:null,colourTolerance);
    } catch(e){setError(e instanceof Error?e.message:String(e));}
    return()=>{
      // The viewport may already have disposed this runtime during project replacement.
      try {runtime.setSurfaceHeatmap(null,20);runtime.setResults(null);} catch {}
    };
  },[runtime,results,enabled,direction,colourTolerance,validTolerance,support,spacingMm]);
  useEffect(()=>{setSupport(null);cached.current=null;},[runtime,results]);
  return {enabled,setEnabled,direction,setDirection,colourTolerance,setColourTolerance,spacingMm,setSpacingMm,
    busy,error:!validTolerance?'Colour tolerance must be positive and finite':error,
    support:support?.runtime===runtime&&support.results===results&&support.spacing===spacingMm?support.data:null,
    retry:()=>setRetry(v=>v+1)};
}
