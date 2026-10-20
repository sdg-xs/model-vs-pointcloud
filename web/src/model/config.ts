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
export const importerSettings = {
  pipelineVersion: 1,
  placementPrecisionPatch: "fragments-3.4.8-placement-1e9-v1",
  CIRCLE_SEGMENTS: 128,
  COORDINATE_TO_ORIGIN: false,
  distanceThreshold: null,
  classes: "all represented IFC entities",
  analysisLod: "GEOMETRY",
  coordinates: "project-metres-z-up",
  geometry: geometrySettings,
};
