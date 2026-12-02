import type { ModelAssetSet, PreparedModelAssets } from '../model/contracts';
import type { Alignment, ComparisonRequest, ExpectedVersions, Finding, ScanPreview, Job, ProjectClient, Results, UploadKind, WorkspaceState, WorkspaceSummary } from './contracts';
export class DevelopmentClient implements ProjectClient {
 private state:WorkspaceState|null=null;
 constructor(private readonly base='') {}
 private async request<T>(path:string,init:RequestInit={}):Promise<T> {
  const response=await fetch(this.base+path,init);
  if(!response.ok) { let detail=response.statusText; try {detail=(await response.json()).detail;} catch {} throw new Error(detail); }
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
 getResults(runId?:string):Promise<Results> {return this.request('/api/results'+(runId?'?runId='+encodeURIComponent(runId):''));}
 async saveFinding(finding:Finding):Promise<Finding> {const body={state:finding.state,notes:finding.notes,expected:await this.versions()};const result=await this.request<Finding>(finding.id?'/api/findings/'+encodeURIComponent(finding.id):'/api/findings',this.json(finding.id?body:{...body,sample_index:finding.sample_index,run_id:finding.run_id},finding.id?'PATCH':'POST'));await this.getState();return result;}
 async exportFindings(includeAll:boolean):Promise<Blob> {const response=await fetch(this.base+'/api/export.csv?include_all='+includeAll);if(!response.ok)throw new Error('Export failed');return response.blob();}
}
export const developmentClient=new DevelopmentClient();
export async function readArtifact(artifactId:string,signal?:AbortSignal):Promise<Blob> {
 const response=await fetch('/api/assets/'+encodeURIComponent(artifactId),{signal});
 if(!response.ok) throw new Error('Artifact read failed');
 return response.blob();
}
