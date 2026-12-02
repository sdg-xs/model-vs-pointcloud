import assert from 'node:assert/strict';
import { heatColour, heatColours } from '../web/src/heatmap/colours';
import { buildSurfaceSupport } from '../web/src/heatmap/surface-support';
import { computeSupport } from '../web/src/heatmap/compute-support';

const range={min:0,max:80};
const green=heatColour(20,range), yellow=heatColour(40,range), red=heatColour(80,range);
assert.ok(green[1]>green[0] && green[1]>green[2]);
assert.ok(yellow[0]>.8 && yellow[1]>.6 && yellow[2]<.2);
assert.ok(red[0]>.8 && red[1]<.4);
assert.deepEqual(heatColour(8000,range),red);
const shiftedRange={min:10,max:50};
assert.deepEqual(heatColour(0,shiftedRange),heatColour(10,shiftedRange));
assert.deepEqual(heatColour(20,shiftedRange),green);
assert.deepEqual(heatColour(30,shiftedRange),yellow);
assert.deepEqual(heatColour(50,shiftedRange),red);
assert.deepEqual(heatColour(100,shiftedRange),red);
assert.throws(()=>heatColour(0,{min:10,max:10}),/range/);
assert.throws(()=>heatColour(0,{min:-1,max:10}),/range/);
assert.throws(()=>heatColour(NaN,range),/finite/);
assert.equal(heatColours(new Float64Array([0,10,40]),range).length,9);

const mesh={positions:new Float64Array([0,0,0,.09,0,0,0,.09,0]),indices:new Uint32Array([0,1,2]),triangleElements:new Uint32Array([7])};
for(const offset of [0,.01,.04]) {
 const support=buildSurfaceSupport(mesh,new Float64Array([.03,.03,offset]));
 assert.equal(support.distancesMm.length,1);
 assert.ok(Math.abs(support.distancesMm[0]-offset*1000)<1e-8);
 assert.equal(support.elementIndices[0],7);
 assert.deepEqual(support.positions,mesh.positions);
}
const split=buildSurfaceSupport(mesh,new Float64Array([.03,.03,.01]),{spacingM:.035});
assert.ok(split.distancesMm.length>1);
for(let i=0;i<split.positions.length;i+=9) {
 const t=split.positions.slice(i,i+9);
 for(const [a,b] of [[0,3],[3,6],[6,0]])assert.ok(Math.hypot(t[a]-t[b],t[a+1]-t[b+1],t[a+2]-t[b+2])<=.035+1e-12);
 assert.equal(split.elementIndices[i/9],7);
 const centre=[0,1,2].map(k=>(t[k]+t[k+3]+t[k+6])/3);
 assert.ok(Math.abs(split.distancesMm[i/9]-Math.hypot(centre[0]-.03,centre[1]-.03,centre[2]-.01)*1000)<1e-8);
}
const scan=new Float64Array(Array.from({length:90},(_,i)=>Math.sin(i*71.3)*.12));
const random=buildSurfaceSupport(mesh,scan,{spacingM:.035});
for(let i=0;i<random.distancesMm.length;i++) {
 const p=random.positions.slice(i*9,i*9+9), centre=[0,1,2].map(k=>(p[k]+p[k+3]+p[k+6])/3);
 let nearest=Infinity;
 for(let j=0;j<scan.length;j+=3)nearest=Math.min(nearest,Math.hypot(...centre.map((v,k)=>v-scan[j+k])));
 assert.ok(Math.abs(nearest*1000-random.distancesMm[i])<1e-8);
}
const shift=[1e6,2e6,30];
const shifted={...mesh,positions:Float64Array.from(mesh.positions,(v,i)=>v+shift[i%3])};
const far=buildSurfaceSupport(shifted,new Float64Array([1e6+.03,2e6+.03,30.04]));
assert.ok(Math.abs(far.distancesMm[0]-40)<.001);
assert.throws(()=>buildSurfaceSupport(mesh,scan,{spacingM:.001,maxPatches:2}),/limit|spacing/i);
assert.throws(()=>buildSurfaceSupport(mesh,new Float64Array()),/sample/i);
assert.throws(()=>buildSurfaceSupport({...mesh,indices:new Uint32Array([0,1,9])},scan),/index/i);
assert.throws(()=>buildSurfaceSupport(mesh,scan,{spacingM:NaN}),/spacing/i);
assert.throws(()=>buildSurfaceSupport({...mesh,positions:new Float64Array([NaN,0,0])},scan),/finite|index/i);
console.log('PASS heatmap gradient, exact sampled support, subdivision, shifted coordinates, element identity and budget validation');

const workers:any[]=[];
class FakeWorker {
  onmessage:any; onerror:any; ended=false;
  constructor(public url:string){workers.push(this);}
  postMessage(){}
  terminate(){this.ended=true;}
}
Object.assign(globalThis,{Worker:FakeWorker});
const cancelled=new AbortController();cancelled.abort();
await assert.rejects(computeSupport(mesh,scan,.15,cancelled.signal),{name:'AbortError'});
assert.equal(workers.length,0);
const signal=new AbortController();
const pending=computeSupport(mesh,scan,.15,signal.signal);
assert.equal(workers.at(-1).url,'/heatmap-worker.js');
signal.abort();await assert.rejects(pending,{name:'AbortError'});assert.equal(workers.at(-1).ended,true);
const success=computeSupport(mesh,scan,.15,new AbortController().signal);
workers.at(-1).onmessage({data:{result:split}});
assert.equal(await success,split);assert.equal(workers.at(-1).ended,true);
const failure=computeSupport(mesh,scan,.15,new AbortController().signal);
workers.at(-1).onmessage({data:{error:'Surface patch limit exceeded'}});
await assert.rejects(failure,/patch limit/);assert.equal(workers.at(-1).ended,true);
const crash=computeSupport(mesh,scan,.15,new AbortController().signal);
workers.at(-1).onerror({preventDefault(){}});
await assert.rejects(crash,/worker failed/);assert.equal(workers.at(-1).ended,true);
console.log('PASS heatmap worker success, cancellation and error cleanup');
