import type { ModelAssetSet, PreparedModelAssets } from '../model/contracts';
import type { Alignment, ComparisonRequest, ExpectedVersions, Finding, ScanPreview, Job, ProjectClient, Results, Run, UploadKind, WorkspaceState, WorkspaceSummary } from './contracts';
export class ApiError extends Error {
 constructor(message:string,readonly status:number|null=null,readonly network=false) {super(message);this.name='ApiError';}
}
export function formatErrorDetail(detail:unknown,fallback:string):string {
 if(typeof detail==='string'&&detail.trim()) return detail;
 if(Array.isArray(detail)) {
  const parts=detail.map(item=>{
   if(!item||typeof item!=='object') return String(item);
   const {loc,msg}=item as {loc?:unknown[];msg?:unknown};
   const field=Array.isArray(loc)?loc.filter(part=>part!=='body').join('.'):'';
   return (field?field+': ':'')+String(msg??JSON.stringify(item));
  });
  if(parts.length) return 'Invalid request: '+parts.join('; ');
 }
 if(detail&&typeof detail==='object') return JSON.stringify(detail);
 return fallback;
}
async function send(url:string,init?:RequestInit):Promise<Response> {
 let response:Response;
 try {response=await fetch(url,init);}
 catch(error) {
  if(error instanceof DOMException&&error.name==='AbortError') throw error;
  throw new ApiError('The application service could not be reached',null,true);
 }
 if(!response.ok) {
  if(response.headers.get('X-Service-Unreachable')) throw new ApiError('The application service could not be reached',response.status,true);
  const fallback=`Request failed (${response.status}${response.statusText?' '+response.statusText:''})`;
  let detail:unknown;
  try {const text=(await response.text()).trim();try {detail=JSON.parse(text).detail;} catch {detail=text.length<300&&!text.startsWith('<')?text:undefined;}} catch {}
  throw new ApiError(formatErrorDetail(detail,fallback),response.status);
 }
 return response;
}
export class DevelopmentClient implements ProjectClient {
 private static readonly maxDisplayedResults=1_000_000;
 private state:WorkspaceState|null=null;
 constructor(private readonly base='') {}
 private async request<T>(path:string,init:RequestInit={}):Promise<T> {
  const response=await send(this.base+path,init);
  return response.json() as Promise<T>;
 }
 private json(body:unknown,method='POST'):RequestInit {return {method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)};}
 private async versions():Promise<ExpectedVersions> {
  // Preserve the action's cached identities; server rejects a stale view.
  if(!this.state) await this.getState();
  const p=this.state?.project;if(!p) throw new Error('Open a project first');
  return {projectId:p.id,modelVersionId:p.model_assets?.manifest.modelVersionId??null,scanVersionId:p.scan_asset?.scanVersionId??null,alignmentRevision:p.alignment.revision};
 }
 async createProject(name:string):Promise<WorkspaceSummary> {const result=await this.request<WorkspaceSummary>('/api/workspaces',this.json({name}));await this.getState();return result;}
 listProjects():Promise<WorkspaceSummary[]> {return this.request('/api/workspaces');}
 async deleteProject(projectId:string):Promise<void> {await this.request('/api/workspaces/'+encodeURIComponent(projectId),{method:'DELETE'});await this.getState();}
 async getState():Promise<WorkspaceState> {this.state=await this.request('/api/state');return this.state!;}
 async openProject(projectId:string):Promise<WorkspaceState> {this.state=await this.request('/api/workspaces/'+encodeURIComponent(projectId)+'/open',this.json({}));return this.state!;}
 async uploadModel(assets:PreparedModelAssets,signal?:AbortSignal):Promise<ModelAssetSet> {
  const body=new FormData();body.set('projectId',assets.manifest.projectId);body.set('manifest',JSON.stringify(assets.manifest));body.set('expected',JSON.stringify(await this.versions()));
  for(const key of ['ifc','fragments','mesh'] as const) {
   const blob=assets.files[key]; if(!blob) continue; body.set(key,blob,blob instanceof File ? blob.name : key);
  }
  const result=await this.request<ModelAssetSet>('/api/model-assets',{method:'POST',body,signal});await this.getState();return result;
 }
 async activateUpload(projectId:string,kind:UploadKind,id:string):Promise<void> {
  await this.request(`/api/workspaces/${encodeURIComponent(projectId)}/uploads/${kind}/activate`,this.json({ids:[id],expected:await this.versions()}));
 }
 async deleteUploads(projectId:string,kind:UploadKind,ids:string[]):Promise<void> {
  await this.request(`/api/workspaces/${encodeURIComponent(projectId)}/uploads/${kind}`,this.json({ids,expected:await this.versions()},'DELETE'));
 }
 async uploadScan(projectId:string,file:File,signal?:AbortSignal):Promise<{scanVersionId:string;sourceSha256:string;job:Job}> {
  const body=new FormData();body.set('projectId',projectId);body.set('file',file);body.set('expected',JSON.stringify(await this.versions()));
  const result=await this.request<{scanVersionId:string;sourceSha256:string;job:Job}>('/api/scan-assets',{method:'POST',body,signal});await this.getState();return result;
 }
 getScanPreview():Promise<ScanPreview> {return this.request('/api/geometry?include_model=false');}
 private async alignment(path:string,body:Record<string,unknown>,method='POST'):Promise<Alignment> {const result=await this.request<Alignment>(path,this.json({...body,expected:await this.versions()},method));await this.getState();return result;}
 setAlignment(source_points:number[][],target_points:number[][]):Promise<Alignment> {return this.alignment('/api/alignment',{source_points,target_points});}
 async setAlignmentTransform(matrix:number[][],expected:ExpectedVersions):Promise<Alignment> {
  const result=await this.request<Alignment>('/api/alignment/transform',this.json({matrix,expected}));
  await this.getState();return result;
 }
 resetAlignment():Promise<Alignment> {return this.alignment('/api/alignment',{},'DELETE');}
 async confirmAlignment(revision:number):Promise<Alignment> {const expected=await this.versions();if(expected.alignmentRevision!==revision) throw new Error('Alignment changed; refresh state');return this.alignment('/api/alignment/confirm',{});}
 async unlockAlignment(revision:number):Promise<Alignment> {const expected=await this.versions();if(expected.alignmentRevision!==revision) throw new Error('Alignment changed; refresh state');return this.alignment('/api/alignment/unlock',{});}
 async compare(request:ComparisonRequest):Promise<{job:Job}> {return this.request('/api/compare',this.json({...request,expected:await this.versions()}));}
 async getResults(runId?:string):Promise<Results> {
  if(!this.state) await this.getState();
  const activeRun=runId??this.state?.project?.active_run??undefined;
  if(!activeRun) throw new Error('No active comparison results');
  const metadata=await this.request<Run>(`/api/results/${encodeURIComponent(activeRun)}/metadata`);
  if(!Number.isSafeInteger(metadata.sample_count)||metadata.sample_count<1)
   throw new Error('The result metadata contains an invalid measured point count');
  const displayCount=Math.min(metadata.sample_count,DevelopmentClient.maxDisplayedResults);
  const sampleIndices=new Uint32Array(displayCount);
  for(let i=0;i<displayCount;i++)
   sampleIndices[i]=displayCount===1?0:Math.floor(i*(metadata.sample_count-1)/(displayCount-1));
  const points=new Float64Array(displayCount*3),distances=new Float64Array(displayCount);
  const suspect=new Uint8Array(displayCount),elementIndices=new Float64Array(displayCount);
  let attributionAmbiguous:Uint8Array|undefined;
  let target=0;
  for(let offset=0;offset<metadata.sample_count;offset+=100_000) {
   const page=await this.request<{offset:number;count:number;points:number[][];distances_mm:number[];suspect:boolean[];element_indices:number[];attribution_ambiguous?:boolean[]}>(
    `/api/results/${encodeURIComponent(activeRun)}/chunks?offset=${offset}&limit=100000`);
   const expectedCount=Math.min(100_000,metadata.sample_count-offset);
   if(page.offset!==offset||page.count!==expectedCount||page.points.length!==expectedCount||
      page.distances_mm.length!==expectedCount||page.suspect.length!==expectedCount||
      page.element_indices.length!==expectedCount||page.points.some(point=>point.length!==3)||
      (page.attribution_ambiguous&&page.attribution_ambiguous.length!==expectedCount))
    throw new Error('The result service returned an invalid chunk');
   if(page.attribution_ambiguous&&!attributionAmbiguous)attributionAmbiguous=new Uint8Array(displayCount);
   const pageEnd=offset+page.count;
   while(target<displayCount&&sampleIndices[target]<pageEnd) {
    const source=sampleIndices[target]-offset,point=page.points[source];
    points.set(point,target*3);distances[target]=page.distances_mm[source];
    suspect[target]=page.suspect[source]?1:0;elementIndices[target]=page.element_indices[source];
    if(attributionAmbiguous)attributionAmbiguous[target]=page.attribution_ambiguous?.[source]?1:0;
    target++;
   }
  }
  if(target!==displayCount) throw new Error('The result service did not return every displayed sample');
  return {...metadata,display_count:displayCount,sample_indices:sampleIndices,points,distances_mm:distances,
   suspect,element_indices:elementIndices,...(attributionAmbiguous?{attribution_ambiguous:attributionAmbiguous}:{})};
 }
 async saveFinding(finding:Finding):Promise<Finding> {const body={state:finding.state,notes:finding.notes,expected:await this.versions()};const result=await this.request<Finding>(finding.id?'/api/findings/'+encodeURIComponent(finding.id):'/api/findings',this.json(finding.id?body:{...body,sample_index:finding.sample_index,run_id:finding.run_id},finding.id?'PATCH':'POST'));await this.getState();return result;}
 async exportFindings(includeAll:boolean):Promise<Blob> {return (await send(this.base+'/api/export.csv?include_all='+includeAll)).blob();}
}
export const developmentClient=new DevelopmentClient();
export async function readArtifact(artifactId:string,signal?:AbortSignal):Promise<Blob> {
 return (await send('/api/assets/'+encodeURIComponent(artifactId),{signal})).blob();
}
