import type { ModelAssetSet, PreparedModelAssets } from '../model/contracts';
export interface ExpectedVersions { projectId:string; modelVersionId:string|null; scanVersionId:string|null; alignmentRevision:number }
export interface Job { status:string; stage:string; error:string|null }
export interface Alignment { matrix:number[][]; revision:number; confirmed:boolean; rms_mm:number|null; residuals_mm:number[] }
export interface WorkspaceSummary { projectId:string; name:string; status:string }
export interface Finding { id?:string; sample_index:number; state:'unreviewed'|'confirmed'|'dismissed'; notes:string; run_id?:string; modelVersionId?:string; scanVersionId?:string; guid?:string; location?:number[]; distance_mm?:number }
export interface Run { id:string; modelVersionId:string|null; scanVersionId:string|null; sample_count:number; tolerance_mm:number; [key:string]:unknown }
export interface Results extends Run { points:number[][]; distances_mm:number[]; element_indices:number[]; suspect:boolean[] }
export interface Project extends WorkspaceSummary {
 id:string; model_assets:ModelAssetSet|null;
 scan_asset:{scanVersionId:string; sourceSha256:string; artifact:{artifactId:string;sha256:string;byteLength:number}}|null;
 alignment:Alignment; active_run:string|null; runs:Run[]; findings:Finding[];
 scan_summary:Record<string,unknown>|null; model_summary:Record<string,unknown>|null;
}
export interface WorkspaceState { project:Project|null; job:Job; limits?:{modelBytes:number;scanBytes:number} }
export interface ComparisonRequest { bounds?:number[][]|null; tolerance_mm?:number; voxel_mm?:number; max_points?:number }
export interface GeometryPreview { model:{elements:{guid:string;type:string;name:string}[];bounds:number[][]}; scan:{points:number[][];bounds:number[][];sample_count:number;valid_count:number;preview_count:number;preview_sampled:boolean}; alignment:Alignment }
export interface ProjectClient {
 createProject(name:string):Promise<WorkspaceSummary>; listProjects():Promise<WorkspaceSummary[]>;
 uploadModel(assets:PreparedModelAssets,signal?:AbortSignal):Promise<ModelAssetSet>;
 uploadScan(projectId:string,file:File,signal?:AbortSignal):Promise<{scanVersionId:string;sourceSha256:string;job:Job}>;
 getState():Promise<WorkspaceState>; openProject(projectId:string):Promise<WorkspaceState>;
 getGeometry():Promise<GeometryPreview>; setAlignment(source_points:number[][],target_points:number[][]):Promise<Alignment>;
 resetAlignment():Promise<Alignment>; confirmAlignment(revision:number):Promise<Alignment>;
 compare(request:ComparisonRequest):Promise<{job:Job}>; getResults(runId?:string):Promise<Results>;
 saveFinding(finding:Finding):Promise<Finding>; exportFindings(includeAll:boolean):Promise<Blob>;
}
