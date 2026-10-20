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
export interface ModelManifest {
  schemaVersion: 1;
  projectId: string;
  modelVersionId: string;
  sourceSha256: string;
  importer: {
    packages: Record<string, string>;
    settings: Record<string, unknown>;
  };
  sourceUnits: { name: string; metresPerUnit: number };
  /** Column-major, column-vector: importer metre/Y-up frame to project metre/Z-up. */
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
  artifacts: Record<
    "ifc" | "fragments" | "mesh",
    { sha256: string; byteLength: number }
  >;
}
export interface PreparedModelAssets {
  kind: "prepared";
  manifest: ModelManifest;
  files: Record<"ifc" | "fragments" | "mesh", Blob>;
}
export interface ModelAssetSet {
  kind: "stored";
  manifest: ModelManifest;
  artifacts: Record<"ifc" | "fragments" | "mesh", ArtifactRef>;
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
export interface ModelRuntime {
  setSurfaceHeatmap(data: import('../heatmap/surface-support').SurfaceSupport | null, toleranceMm: number): void;
  getNavigation(): Promise<NavigationNode>;
  select(guid: string): Promise<void>;
  focus(guid: string): Promise<void>;
  isolate(guid: string | null): Promise<void>;
  setClip(z: number | null): Promise<void>;
  getAnalysisMesh(): AnalysisMesh;
  dispose(): Promise<void>;
  onSelection(callback: (selection: ModelSelection) => void): () => void;
  getProperties(guid: string): Promise<unknown>;
  setScan(scan: ScanDisplay | null): void;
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
    pointSize?: number;
  }): void;
  setCategoryColors(enabled: boolean): Promise<void>;
  preset(
    view: "top" | "front" | "side" | "perspective" | "isometric" | "interior",
  ): Promise<void>;
  fit(): Promise<void>;
}
