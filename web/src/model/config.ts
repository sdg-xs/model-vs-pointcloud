/** Changing conversion or flattening behavior must increment pipelineVersion. */
export const importerPackages = {
  "@thatopen/fragments": "3.4.8",
  "@thatopen/components": "3.4.9",
  "web-ifc": "0.0.77",
  three: "0.182.0",
};
export const geometrySettings = {
  threshold: 3000,
  precision: 1e6,
  normalPrecision: 1e7,
  planePrecision: 1e6,
  faceThreshold: 0.6,
  forceTransparentSpaces: true,
};
/** Subtraction volumes and abstract entities: never rendered or compared. */
export const nonPhysicalClasses = [
  "IFCOPENINGELEMENT",
  "IFCOPENINGSTANDARDCASE",
  "IFCVOIDINGFEATURE",
  "IFCSPACE",
  "IFCVIRTUALELEMENT",
  "IFCANNOTATION",
  "IFCGRID",
];
export const importerSettings = {
  pipelineVersion: 2,
  placementPrecisionPatch: "fragments-3.4.8-placement-1e9-v1",
  CIRCLE_SEGMENTS: 128,
  COORDINATE_TO_ORIGIN: false,
  distanceThreshold: null,
  classes: "represented IFC entities except non-physical classes",
  excludedClasses: nonPhysicalClasses,
  analysisLod: "GEOMETRY",
  coordinates: "project-metres-z-up",
  geometry: geometrySettings,
};
/** Uploaded .frag files were converted elsewhere; only BIMvsCloud's flattening applies to them. */
export const fragmentsSourceSettings = {
  pipelineVersion: 1,
  source: "uploaded That Open Fragments",
  coordination: "inverse of the stored Fragments coordination matrix",
  excludedClasses: nonPhysicalClasses,
  analysisLod: "GEOMETRY",
  coordinates: "project-metres-z-up",
};
