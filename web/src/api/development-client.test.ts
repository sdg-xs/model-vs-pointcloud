import assert from 'node:assert/strict';
import { DevelopmentClient } from './development-client';
import * as adapter from './development-client';
import type { WorkspaceState } from './contracts';
import type { PreparedModelAssets } from '../model/contracts';

const state:WorkspaceState={project:{id:'p',projectId:'p',name:'Test',status:'ready',model_assets:null,scan_asset:null,alignment:{revision:2,matrix:[],confirmed:false,rms_mm:null,residuals_mm:[]},active_run:null,runs:[],findings:[],scan_summary:null,model_summary:null},job:{status:'ready',stage:'Ready',error:null}};
const requests:{url:string;init:RequestInit}[]=[];
const originalFetch=globalThis.fetch;
globalThis.fetch=async(input,init={})=>{
 const url=String(input);requests.push({url,init});
 if(url.endsWith('/api/state')||url.endsWith('/open'))return Response.json(state);
 if(url.includes('export.csv'))return new Response('csv');
 if(url.endsWith('confirm'))return Response.json(state.project!.alignment);
 return Response.json({kind:'stored',manifest:{},artifacts:{}});
};
try {
 assert.equal(typeof (adapter as Record<string,unknown>).readArtifact,'function');
 const artifact=await (adapter as unknown as {readArtifact:(id:string)=>Promise<Blob>}).readArtifact('id /?');
 assert.equal(artifact instanceof Blob,true);
 assert.equal(requests.at(-1)!.url,'/api/assets/id%20%2F%3F');
 const client=new DevelopmentClient('/dev');
 await client.getState();
 await client.confirmAlignment(2);
 const confirm=requests.find(r=>r.url.endsWith('/confirm'))!;
 assert.deepEqual(JSON.parse(String(confirm.init.body)).expected,{projectId:'p',modelVersionId:null,scanVersionId:null,alignmentRevision:2});
 await assert.rejects(()=>client.confirmAlignment(1),/Alignment changed/);
 await client.setAlignment([[0,0,0]],[[1,1,1]]);
 assert.deepEqual(JSON.parse(String(requests.at(-2)!.init.body)).source_points,[[0,0,0]]);
 await client.resetAlignment();assert.equal(requests.at(-2)!.init.method,'DELETE');
 const assets={kind:'prepared',manifest:{projectId:'p'},files:{ifc:new Blob(['IFC']),fragments:new Blob(['FRAG']),mesh:new Blob(['MESH'])}} as unknown as PreparedModelAssets;
 const controller=new AbortController();await client.uploadModel(assets,controller.signal);
 const upload=requests.find(r=>r.url.endsWith('/model-assets'))!;
 assert.equal(upload.init.signal,controller.signal);
 const body=upload.init.body as FormData;
 assert.deepEqual([...body.keys()].sort(),['expected','fragments','ifc','manifest','mesh','projectId']);
 assert.equal(await (body.get('mesh') as Blob).text(),'MESH');
 await client.compare({tolerance_mm:20});
 const compare=JSON.parse(String(requests.at(-1)!.init.body));assert.equal(compare.tolerance_mm,20);assert.equal(compare.expected.alignmentRevision,2);
 await client.getResults('run 1');assert.match(requests.at(-1)!.url,/runId=run%201/);
 await client.saveFinding({sample_index:0,state:'confirmed',notes:'Check',run_id:'reviewed-run'});
 const finding=requests.find(r=>r.url.endsWith('/findings'))!;assert.equal(JSON.parse(String(finding.init.body)).expected.projectId,'p');assert.equal(JSON.parse(String(finding.init.body)).run_id,'reviewed-run');
 assert.equal(await (await client.exportFindings(true)).text(),'csv');
 globalThis.fetch=async()=>Response.json({detail:'Stale version'},{status:409});
 await assert.rejects(()=>client.compare({}),/Stale version/);
 console.log('DevelopmentClient contract checks passed');
} finally { globalThis.fetch=originalFetch; }
