import type { ModelAssetSet, PreparedModelAssets } from '../model/contracts';
export interface ExpectedVersions { projectId:string; modelVersionId:string|null; scanVersionId:string|null; alignmentRevision:number }
export interface Job { status:string; stage:string; error:string|null; kind?:'comparison'|'scan' }
export interface Alignment { matrix:number[][]; revision:number; confirmed:boolean; rms_mm:number|null; residuals_mm:number[]; source?:'ply-header-offset'|'manual-transform'; offset?:number[] }
export interface WorkspaceSummary { projectId:string; name:string; status:string }
export type UploadKind = 'model'|'scan';
export interface UploadEntry { id:string; name:string; active:boolean; available:boolean; locked?:boolean|null }
export interface Finding { id?:string; sample_index:number; state:'unreviewed'|'confirmed'|'dismissed'; notes:string; run_id?:string; modelVersionId?:string; scanVersionId?:string; guid?:string; location?:number[]; distance_mm?:number }
export interface Run { id:string; modelVersionId:string|null; scanVersionId:string|null; sample_count:number; tolerance_mm:number; [key:string]:unknown }
export interface Results extends Run { display_count:number; sample_indices:Uint32Array; points:Float64Array; distances_mm:Float64Array; element_indices:Float64Array; suspect:Uint8Array; attribution_ambiguous?:Uint8Array; engine?:{name:string}; sampling?:{mode:'automatic'|'full'|'voxel'; source:'original-ply'; region_count:number; capacity:number; capacity_limited:boolean; limiting_resource:string}|null }
export interface Project extends WorkspaceSummary {
 id:string; model_assets:ModelAssetSet|null;
 uploads:Record<UploadKind,UploadEntry[]>;
 scan_asset:{scanVersionId:string; sourceSha256:string; artifact:{artifactId:string;sha256:string;byteLength:number}}|null;
 alignment:Alignment; active_run:string|null; runs:Run[]; findings:Finding[];
 scan_summary:Record<string,unknown>|null; model_summary:Record<string,unknown>|null;
}
export interface WorkspaceState { project:Project|null; job:Job; measurementEngine?:{name:string;available:boolean;detail?:string|null;automaticSampling?:boolean;fullScanC2M?:boolean}; limits?:{modelBytes:number|null;scanBytes:number|null} }
export interface ComparisonRequest { bounds?:number[][]|null; tolerance_mm?:number; voxel_mm?:number|null; max_points?:number; sampling_mode?:'automatic' }
export interface ScanPreview { scan:{points:number[][];bounds:number[][];sample_count:number;valid_count:number;preview_count:number;preview_sampled:boolean}; alignment:Alignment }
export interface ProjectClient {
 createProject(name:string):Promise<WorkspaceSummary>; listProjects():Promise<WorkspaceSummary[]>; deleteProject(projectId:string):Promise<void>;
 uploadModel(assets:PreparedModelAssets,signal?:AbortSignal):Promise<ModelAssetSet>;
 uploadScan(projectId:string,file:File,signal?:AbortSignal):Promise<{scanVersionId:string;sourceSha256:string;job:Job}>;
 activateUpload(projectId:string,kind:UploadKind,id:string):Promise<void>;
 deleteUploads(projectId:string,kind:UploadKind,ids:string[]):Promise<void>;
 getState():Promise<WorkspaceState>; openProject(projectId:string):Promise<WorkspaceState>;
 getScanPreview():Promise<ScanPreview>; setAlignment(source_points:number[][],target_points:number[][]):Promise<Alignment>; setAlignmentTransform(matrix:number[][],expected:ExpectedVersions):Promise<Alignment>;
 resetAlignment():Promise<Alignment>; confirmAlignment(revision:number):Promise<Alignment>; unlockAlignment(revision:number):Promise<Alignment>;
 compare(request:ComparisonRequest):Promise<{job:Job}>; getResults(runId?:string):Promise<Results>;
 saveFinding(finding:Finding):Promise<Finding>; exportFindings(includeAll:boolean):Promise<Blob>;
}
