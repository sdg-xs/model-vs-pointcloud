export interface ElementRecord {
  guid: string;
  type: string;
  name: string;
}
export interface ArtifactRef {
  artifactId: string;
  sha256: string;
  byteLength: number;
}
/** Count is scalar values (XYZ positions count is three times vertex count). */
export interface BufferLayout {
  byteOffset: number;
  byteLength: number;
  /** Scalar count: positions use XYZ scalars (8 bytes each), not vertices. */
  count: number;
}
/** Uploaded model source. Absent in older manifests, which are always IFC. */
export type ModelSourceFormat = "ifc" | "fragments";
/** A Fragments source is itself the Fragments artifact, so it has no separate IFC artifact. */
export type ModelArtifacts<T> = { ifc?: T; fragments: T; mesh: T };
export interface ModelManifest {
  schemaVersion: 1;
  projectId: string;
  modelVersionId: string;
  sourceFormat?: ModelSourceFormat;
  sourceSha256: string;
  importer: {
    packages: Record<string, string>;
    settings: Record<string, unknown>;
  };
  sourceUnits: { name: string; metresPerUnit: number };
  /** Column-major, column-vector: Fragments metre/Y-up frame to project metre/Z-up,
   * including the inverse of any origin shift stored in the Fragments file. */
  modelToProject: number[];
  bounds: { min: number[]; max: number[] };
  elements: ElementRecord[];
  warnings: string[];
  counts: {
    elements: number;
    vertices: number;
    triangles: number;
    classes: Record<string, number>;
  };
  mesh: {
    positions: BufferLayout;
    indices: BufferLayout;
    triangleElements: BufferLayout;
    byteOrder: "little-endian";
    coordinateSystem: "project-metres-z-up";
  };
  artifacts: ModelArtifacts<{ sha256: string; byteLength: number }>;
}
export interface PreparedModelAssets {
  kind: "prepared";
  manifest: ModelManifest;
  files: ModelArtifacts<Blob>;
}
export interface ModelAssetSet {
  kind: "stored";
  manifest: ModelManifest;
  artifacts: ModelArtifacts<ArtifactRef>;
}
export interface AnalysisMesh {
  positions: Float64Array;
  indices: Uint32Array;
  triangleElements: Uint32Array;
  elements: ElementRecord[];
}
export interface ModelSelection {
  projectId: string;
  modelVersionId: string;
  guid: string;
  point?: number[];
}
export interface ScanDisplay {
  positions: Float32Array | Float64Array;
  colors?: Float32Array;
  matrix?: number[];
}
export interface NavigationNode {
  guid: string;
  name: string;
  type: string;
  renderable: boolean;
  children: NavigationNode[];
}
export type SectionTool = "Resize" | "Rotate" | "Move";
export type ScanTool = "Move" | "Rotate";
export type ScanTransformEvent =
  | { type: "selected" | "deselected" | "start" | "cancel" }
  | { type: "commit"; matrix: number[] };
export interface ModelRuntime {
  setSurfaceHeatmap(data: import('../heatmap/surface-support').SurfaceSupport | null, range: import('../heatmap/colours').ColourRange): void;
  getNavigation(): Promise<NavigationNode>;
  select(guid: string): Promise<void>;
  focus(guid: string): Promise<void>;
  isolate(guid: string | null): Promise<void>;
  setSectionBox(bounds: ModelManifest["bounds"] | null): Promise<void>;
  setSectionTool(tool: SectionTool | null, interactive?: boolean): Promise<void>;
  getAnalysisMesh(): AnalysisMesh;
  dispose(): Promise<void>;
  onSelection(callback: (selection: ModelSelection) => void): () => void;
  onScanTransform(callback: (event: ScanTransformEvent) => void): () => void;
  selectScan(enabled: boolean): void;
  selectScanFromList(): void;
  setScanTool(tool: ScanTool | null): void;
  getProperties(guid: string): Promise<unknown>;
  setScan(scan: ScanDisplay | null): void;
  /** Gaussian splat PLY in the scan frame; shares the scan alignment matrix. */
  setSplat(file: File | null): Promise<{ count: number } | null>;
  /** Column-major scan-to-project matrix, applied only to scan display data. */
  setAlignment(matrix: number[]): void;
  setResults(
    result: {
      positions: Float32Array | Float64Array;
      colors?: Float32Array;
    } | null,
  ): void;
  setDisplay(options: {
    model?: boolean;
    scan?: boolean;
    results?: boolean;
    splat?: boolean;
    pointSize?: number;
  }): void;
  setCategoryColors(enabled: boolean): Promise<void>;
  preset(
    view: "top" | "front" | "side" | "perspective" | "isometric" | "interior",
  ): Promise<void>;
  fit(): Promise<void>;
}
