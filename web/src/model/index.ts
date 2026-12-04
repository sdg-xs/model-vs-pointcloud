import * as THREE from "three";
import { FragmentsModels } from "@thatopen/fragments";
import CameraControls from "camera-controls";
import { createSectionBox } from "./section-box";
import { createScanTransform } from "./scan-transform";
import { readArtifact } from "../api/development-client";
import {
  fragmentsSourceSettings,
  importerPackages as packages,
  importerSettings as settings,
  nonPhysicalClasses,
} from "./config";
import { heatColours } from '../heatmap/colours';
import type {
  AnalysisMesh,
  ModelArtifacts,
  ModelManifest,
  PreparedModelAssets,
  ModelAssetSet,
  ModelRuntime,
  ModelSelection,
  NavigationNode,
  ScanTransformEvent,
  ScanTool,
} from "./contracts";
export * from "./contracts";
export async function sha256(blob: Blob): Promise<string> {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()),
    ),
    (x) => x.toString(16).padStart(2, "0"),
  ).join("");
}
// All matrices are column-major, column vectors; IFC engine Y-up -> project Z-up.
const projectMatrix = new THREE.Matrix4().makeRotationX(Math.PI / 2);

function enableSplatClipping(material: THREE.ShaderMaterial) {
  // Spark draws projected billboards, not ordinary meshes with a model-view vertex.
  // Clip their rasterized fragments with the same camera-space planes as the BIM.
  const inject = (shader: string, chunk: string, before: string) => {
    const anchor = `#include <${chunk}>`;
    if (!shader.includes(anchor)) throw Error(`Unsupported Spark shader: missing ${chunk}`);
    return shader.replaceAll(anchor, `${before}\n${anchor}`);
  };
  material.vertexShader = inject(
    inject(material.vertexShader, "logdepthbuf_pars_vertex", "#include <clipping_planes_pars_vertex>"),
    "logdepthbuf_vertex",
    "#if NUM_CLIPPING_PLANES > 0\nvClipPosition = -(inverse(projectionMatrix) * gl_Position).xyz;\n#endif",
  );
  material.fragmentShader = inject(
    inject(material.fragmentShader, "logdepthbuf_pars_fragment", "#include <clipping_planes_pars_fragment>"),
    "logdepthbuf_fragment", "#include <clipping_planes_fragment>",
  );
  material.clipping = true;
}

const activeImports = new Map<string, () => void>();
const nonPhysical = new Set(nonPhysicalClasses);
function aborted() {
  return new DOMException("Model import cancelled", "AbortError");
}
/** A .frag (for example from the rvt2frag Revit exporter) is used as converted; an .ifc is converted here. */
export function isFragmentsFile(file: { name: string }) {
  return /\.frag$/i.test(file.name);
}
type FragmentsModel = Awaited<ReturnType<FragmentsModels["load"]>>;
/**
 * Converters may move geometry to the origin (That Open's default COORDINATE_TO_ORIGIN) and store the
 * shift as the model's coordination matrix. Undoing it restores project coordinates; a rounded rotation
 * could not be undone exactly, so only exact rigid offsets are accepted.
 */
async function fragmentsToProject(model: FragmentsModel) {
  const values = await model.getCoordinates();
  const [, , , xx, xy, xz, yx, yy, yz] = values;
  const xAxis = new THREE.Vector3(xx, xy, xz), yAxis = new THREE.Vector3(yx, yy, yz);
  if (values.length !== 9 || !values.every(Number.isFinite) ||
    Math.abs(xAxis.length() - 1) > 1e-9 || Math.abs(yAxis.length() - 1) > 1e-9 || Math.abs(xAxis.dot(yAxis)) > 1e-9)
    throw Error("Unsupported Fragments coordinate offset: its axes are not exactly orthonormal");
  const coordination = (await model.getCoordinationMatrix()).clone();
  return projectMatrix.clone().multiply(coordination.invert());
}
export async function importModel(
  file: File,
  options: {
    projectId: string;
    signal: AbortSignal;
    onProgress: (p: number) => void;
  },
): Promise<PreparedModelAssets> {
  const fragmentsSource = isFragmentsFile(file);
  if (options.signal.aborted) throw aborted();
  activeImports.get(options.projectId)?.();
  let worker: Worker | undefined;
  let cancelled = false;
  let rejectPending: (e: unknown) => void = () => {};
  const cancel = () => {
    cancelled = true;
    worker?.terminate();
    rejectPending(aborted());
  };
  activeImports.set(options.projectId, cancel);
  options.signal.addEventListener("abort", cancel, { once: true });
  let core: FragmentsModels | undefined;
  try {
    const source = new File([await file.arrayBuffer()], file.name);
    const sourceSha256 = await sha256(source);
    const importer = { packages, settings: fragmentsSource ? fragmentsSourceSettings : settings };
    const modelVersionId = await sha256(
      new Blob([sourceSha256 + JSON.stringify(importer)]),
    );
    if (cancelled) throw aborted();
    let converted: {
      fragments: Uint8Array<ArrayBuffer>;
      units: ModelManifest["sourceUnits"];
      candidates: { guid: string; type: number }[];
    };
    if (fragmentsSource) {
      // Fragments geometry is already in metres; the original IFC length unit is not stored in the file.
      converted = {
        fragments: new Uint8Array(await source.arrayBuffer()),
        units: { name: "METRE", metresPerUnit: 1 },
        candidates: [],
      };
    } else {
      const conversion = worker = new Worker("/model-import-worker.js", { type: "module" });
      converted = await new Promise((resolve, reject) => {
        rejectPending = reject;
        conversion.onerror = (e) => reject(Error(e.message));
        conversion.onmessage = ({ data }) => {
          if (data.error) reject(Error(data.error));
          else if (data.fragments) resolve(data);
          else options.onProgress(Math.min(0.8, data.progress * 0.8));
        };
        source.arrayBuffer().then((bytes) =>
          conversion.postMessage({
            bytes: new Uint8Array(bytes),
            id: modelVersionId,
          }),
        );
      });
      conversion.terminate();
    }
    if (cancelled) throw aborted();
    const fragments = fragmentsSource ? source : new Blob([converted.fragments]);
    core = new FragmentsModels("/fragments-worker.mjs", { maxWorkers: 2 });
    let model: FragmentsModel;
    try {
      model = await core.load(converted.fragments, {
        modelId: modelVersionId,
        camera: new THREE.PerspectiveCamera(),
      });
    } catch (error) {
      if (!fragmentsSource || cancelled) throw error;
      throw Error(`Not a readable That Open Fragments file: ${(error as Error)?.message ?? error}`);
    }
    if (cancelled) throw aborted();
    const modelToProject = fragmentsSource ? await fragmentsToProject(model) : projectMatrix.clone();
    const ids = await model.getItemsIdsWithGeometry();
    const guids = await model.getGuidsByLocalIds(ids);
    const props = await model.getItemsData(ids, { attributesDefault: true });
    const order = ids
      .map((id, i) => ({ id, guid: guids[i], data: props[i] }))
      .sort((a, b) =>
        String(a.guid) < String(b.guid)
          ? -1
          : String(a.guid) > String(b.guid)
            ? 1
            : 0,
      );
    const elements: AnalysisMesh["elements"] = [];
    const positions: number[] = [],
      indices: number[] = [],
      triangleElements: number[] = [];
    const warnings: string[] = [];
    const excluded: Record<string, number> = {};
    const min = [Infinity, Infinity, Infinity],
      max = [-Infinity, -Infinity, -Infinity];
    for (let start = 0; start < order.length; start += 100) {
      if (cancelled) throw aborted();
      const batch = order.slice(start, start + 100);
      const geometries = await model.getItemsGeometry(
        batch.map((x) => x.id),
        0 /* CurrentLod.GEOMETRY */,
      );
      for (let i = 0; i < batch.length; i++) {
        const item = batch[i];
        if (!item.guid) throw Error("Renderable item missing IFC GUID");
        const data: any = item.data;
        const type = String(
          data?._category?.value ?? data?._category ?? "UNKNOWN",
        );
        // The IFC path never converts these; a third-party .frag may contain them.
        if (nonPhysical.has(type.toUpperCase())) {
          excluded[type] = (excluded[type] ?? 0) + 1;
          continue;
        }
        const elementIndex = elements.length;
        elements.push({
          guid: item.guid,
          type,
          name: String(data?.Name?.value ?? ""),
        });
        for (const g of geometries[i] ?? []) {
          if (!g.positions || !g.indices)
            throw Error("Full-resolution geometry missing for " + item.guid);
          const transform = modelToProject
            .clone()
            .multiply(new THREE.Matrix4().copy(g.transform));
          const offset = positions.length / 3;
          for (let v = 0; v < g.positions.length; v += 3) {
            const p = new THREE.Vector3(
              g.positions[v],
              g.positions[v + 1],
              g.positions[v + 2],
            ).applyMatrix4(transform);
            positions.push(p.x, p.y, p.z);
            [p.x, p.y, p.z].forEach((n, k) => {
              min[k] = Math.min(min[k], n);
              max[k] = Math.max(max[k], n);
            });
          }
          for (const index of g.indices) indices.push(index + offset);
          for (let t = 0; t < g.indices.length; t += 3)
            triangleElements.push(elementIndex);
        }
      }
      options.onProgress(0.8 + (0.19 * (start + batch.length)) / order.length);
    }
    if (!indices.length) throw Error("Model contains no analysis triangles");
    const imported = new Set(elements.map((x) => x.guid));
    for (const c of converted.candidates)
      if (!imported.has(c.guid))
        warnings.push(
          `Represented IFC entity has no converted geometry: ${c.guid} (IFC type ${c.type})`,
        );
    if (fragmentsSource) {
      warnings.push(
        "Fragments source: tessellation, placement precision and converted IFC classes were fixed by the program that " +
          "produced this file, and IFC entities it did not convert cannot be detected. Import the IFC for BIMvsCloud's " +
          "full-precision conversion.",
      );
      for (const [type, count] of Object.entries(excluded))
        warnings.push(
          `Non-physical ${type} items excluded from comparison (still drawn in the viewer): ${count}`,
        );
    }
    const p = new Float64Array(positions),
      ix = new Uint32Array(indices),
      te = new Uint32Array(triangleElements);
    const mesh = new Blob([p.buffer, ix.buffer, te.buffer]);
    const files: ModelArtifacts<Blob> = fragmentsSource
      ? { fragments, mesh }
      : { ifc: source, fragments, mesh };
    const artifacts: any = {};
    for (const [key, blob] of Object.entries(files))
      artifacts[key] = { sha256: await sha256(blob), byteLength: blob.size };
    const classes: Record<string, number> = {};
    for (const e of elements) classes[e.type] = (classes[e.type] ?? 0) + 1;
    const manifest: ModelManifest = {
      schemaVersion: 1,
      projectId: options.projectId,
      modelVersionId,
      sourceFormat: fragmentsSource ? "fragments" : "ifc",
      sourceSha256,
      importer,
      sourceUnits: converted.units,
      modelToProject: modelToProject.toArray(),
      bounds: { min, max },
      elements,
      warnings,
      counts: {
        elements: elements.length,
        vertices: p.length / 3,
        triangles: te.length,
        classes,
      },
      mesh: {
        positions: { byteOffset: 0, byteLength: p.byteLength, count: p.length },
        indices: {
          byteOffset: p.byteLength,
          byteLength: ix.byteLength,
          count: ix.length,
        },
        triangleElements: {
          byteOffset: p.byteLength + ix.byteLength,
          byteLength: te.byteLength,
          count: te.length,
        },
        byteOrder: "little-endian",
        coordinateSystem: "project-metres-z-up",
      },
      artifacts,
    };
    if (cancelled) throw aborted();
    options.onProgress(1);
    return { kind: "prepared", manifest, files };
  } finally {
    worker?.terminate();
    await core?.dispose();
    options.signal.removeEventListener("abort", cancel);
    if (activeImports.get(options.projectId) === cancel)
      activeImports.delete(options.projectId);
  }
}
export async function readAnalysisMesh(
  blob: Blob,
  manifest: ModelManifest,
): Promise<AnalysisMesh> {
  const buffer = await blob.arrayBuffer();
  const view = (
    key: "positions" | "indices" | "triangleElements",
    Type: any,
  ) => {
    const l = manifest.mesh[key];
    return new Type(buffer, l.byteOffset, l.count);
  };
  return {
    positions: view("positions", Float64Array),
    indices: view("indices", Uint32Array),
    triangleElements: view("triangleElements", Uint32Array),
    elements: manifest.elements,
  };
}

export async function loadModel(
  assets: PreparedModelAssets | ModelAssetSet,
  host: HTMLElement,
  { pickModelElements = true }: { pickModelElements?: boolean } = {},
): Promise<ModelRuntime> {
  const read = async (key: "mesh" | "fragments") => {
    const blob =
      assets.kind === "prepared"
        ? assets.files[key]
        : await readArtifact(assets.artifacts[key].artifactId);
    if ((await sha256(blob)) !== assets.manifest.artifacts[key].sha256)
      throw Error("Artifact integrity check failed");
    return blob;
  };
  const [frag, meshBlob] = await Promise.all([read("fragments"), read("mesh")]);
  const mesh = await readAnalysisMesh(meshBlob, assets.manifest);
  const core = new FragmentsModels("/fragments-worker.mjs", { maxWorkers: 2 });
  let disposed = false;
  let frame = 0;
  let scan: THREE.Points | undefined, results: THREE.Points | undefined;
  let surface: THREE.Group | undefined;
  let isolatedGuid: string | null = null;
  const disposeSurface = () => {
    if (!surface) return;
    surface.removeFromParent();
    for (const child of surface.children) {
      const patch = child as THREE.Mesh;
      patch.geometry.dispose();
      (patch.material as THREE.Material).dispose();
    }
    surface = undefined;
  };
  const listeners = new Set<(s: ModelSelection) => void>();
  const scanListeners = new Set<(event: ScanTransformEvent) => void>();
  const display = { model: true, scan: true, results: true, splat: true, pointSize: 0.025 };
  let splat: import("@sparkjsdev/spark").SplatMesh | undefined;
  let spark: import("@sparkjsdev/spark").SparkRenderer | undefined;
  let splatRequest = 0;
  const disposeSplat = () => {
    splat?.removeFromParent();
    splat?.dispose();
    splat = undefined;
  };
  let alignment: number[] = new THREE.Matrix4().toArray();
  let scanAnchor = new THREE.Vector3();
  const owned: {
    renderer?: THREE.WebGLRenderer;
    controls?: CameraControls;
    observer?: ResizeObserver;
    section?: ReturnType<typeof createSectionBox>;
    scanTransform?: ReturnType<typeof createScanTransform>;
    removePick?: () => void;
    removeNavigation?: () => void;
  } = {};
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(frame);
    owned.observer?.disconnect();
    owned.removePick?.();
    owned.removeNavigation?.();
    owned.controls?.dispose();
    owned.section?.dispose();
    owned.scanTransform?.dispose();
    disposeSurface();
    splatRequest++;
    disposeSplat();
    spark?.dispose();
    for (const points of [scan, results]) {
      points?.geometry.dispose();
      (points?.material as THREE.Material | undefined)?.dispose();
    }
    try {
      await core.dispose();
    } finally {
      owned.renderer?.dispose();
      owned.renderer?.forceContextLoss();
      owned.renderer?.domElement.remove();
      listeners.clear();
      scanListeners.clear();
    }
  };
  // Initialization owns every resource until the complete runtime is returned.
  try {
    CameraControls.install({ THREE });
    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#16202b");
    scene.add(new THREE.AmbientLight(0xffffff, 2));
    const light = new THREE.DirectionalLight(0xffffff, 3);
    light.position.set(5, 4, 10);
    scene.add(light);
    const renderer = owned.renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.localClippingEnabled = true;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.domElement.tabIndex = 0;
    renderer.domElement.setAttribute("aria-label", "3D model viewport. Left-drag to look around, right-drag to pan, middle-drag to orbit. Click here, then use W A S D Q E to move.");
    renderer.domElement.title = "Left-drag to look around from the camera, right-drag to pan, middle-drag to orbit. Use W A S D to move, Q and E to move vertically, and Shift for faster movement.";
    host.append(renderer.domElement);
    const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1e9);
    camera.up.set(0, 0, 1);
    const controls = owned.controls = new CameraControls(camera, renderer.domElement);
    controls.mouseButtons.left = CameraControls.ACTION.NONE;
    controls.mouseButtons.middle = CameraControls.ACTION.ROTATE;
    controls.mouseButtons.right = CameraControls.ACTION.TRUCK;
    const navigationKeys = new Set<string>();
    const movementKeys = new Set(["w", "a", "s", "d", "q", "e"]);
    const canvas = renderer.domElement;
    let lookPointer: number | null = null, dragPointer: number | null = null;
    let lookX = 0, lookY = 0, dragStartX = 0, dragStartY = 0, pointerDragged = false;
    let suppressLookClick = false;
    const sensitivity = 0.003;
    const onNavigationKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (!movementKeys.has(key) && key !== "shift") return;
      navigationKeys.add(key);
      if (movementKeys.has(key)) event.preventDefault();
    };
    const onNavigationKeyUp = (event: KeyboardEvent) => navigationKeys.delete(event.key.toLowerCase());
    const clearNavigation = () => {
      navigationKeys.clear();
      suppressLookClick = false;
      const pointer = lookPointer;
      lookPointer = null;
      dragPointer = null;
      pointerDragged = false;
      if (pointer !== null && canvas.hasPointerCapture(pointer)) canvas.releasePointerCapture(pointer);
    };
    const focusViewport = () => canvas.focus({ preventScroll: true });
    const onLookPointerDown = (event: PointerEvent) => {
      focusViewport();
      if (dragPointer !== null) return;
      dragPointer = event.pointerId;
      dragStartX = event.clientX;
      dragStartY = event.clientY;
      pointerDragged = false;
      suppressLookClick = false;
      if (event.button !== 0 || !event.isPrimary || lookPointer !== null) return;
      lookPointer = event.pointerId;
      lookX = event.clientX;
      lookY = event.clientY;
      canvas.setPointerCapture(event.pointerId);
    };
    const onLookPointerMove = (event: PointerEvent) => {
      if (dragPointer === event.pointerId &&
          Math.abs(event.clientX - dragStartX) + Math.abs(event.clientY - dragStartY) > 3)
        pointerDragged = true;
      if (lookPointer !== event.pointerId) return;
      const dx = event.clientX - lookX;
      const dy = event.clientY - lookY;
      lookX = event.clientX;
      lookY = event.clientY;
      const position = camera.position;
      const target = controls.getTarget(new THREE.Vector3());
      const direction = target.sub(position);
      const distance = direction.length();
      if (!distance) return;
      direction.multiplyScalar(1 / distance);
      const up = camera.up.clone().normalize();
      direction.applyQuaternion(new THREE.Quaternion().setFromAxisAngle(up, -dx * sensitivity));
      const right = direction.clone().cross(up).normalize();
      const polar = Math.acos(THREE.MathUtils.clamp(direction.dot(up), -1, 1));
      const nextPolar = THREE.MathUtils.clamp(polar + dy * sensitivity, 0.01, Math.PI - 0.01);
      direction.applyQuaternion(new THREE.Quaternion().setFromAxisAngle(right, polar - nextPolar));
      const nextTarget = position.clone().addScaledVector(direction, distance);
      void controls.setTarget(nextTarget.x, nextTarget.y, nextTarget.z, false);
      event.preventDefault();
    };
    const onLookPointerEnd = (event: PointerEvent) => {
      if (dragPointer === event.pointerId) {
        suppressLookClick = event.type === "pointerup" && pointerDragged;
        dragPointer = null;
        pointerDragged = false;
      }
      if (lookPointer === event.pointerId) {
        lookPointer = null;
        if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      }
    };
    const onLookClick = (event: MouseEvent) => {
      if (!suppressLookClick) return;
      suppressLookClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    canvas.addEventListener("pointerdown", onLookPointerDown);
    document.addEventListener("pointermove", onLookPointerMove);
    document.addEventListener("pointerup", onLookPointerEnd);
    document.addEventListener("pointercancel", onLookPointerEnd);
    canvas.addEventListener("lostpointercapture", onLookPointerEnd);
    canvas.addEventListener("click", onLookClick);
    canvas.addEventListener("keydown", onNavigationKeyDown);
    canvas.addEventListener("keyup", onNavigationKeyUp);
    canvas.addEventListener("blur", clearNavigation);
    window.addEventListener("blur", clearNavigation);
    owned.removeNavigation = () => {
      canvas.removeEventListener("pointerdown", onLookPointerDown);
      document.removeEventListener("pointermove", onLookPointerMove);
      document.removeEventListener("pointerup", onLookPointerEnd);
      document.removeEventListener("pointercancel", onLookPointerEnd);
      canvas.removeEventListener("lostpointercapture", onLookPointerEnd);
      canvas.removeEventListener("click", onLookClick);
      canvas.removeEventListener("keydown", onNavigationKeyDown);
      canvas.removeEventListener("keyup", onNavigationKeyUp);
      canvas.removeEventListener("blur", clearNavigation);
      window.removeEventListener("blur", clearNavigation);
      navigationKeys.clear();
    };
    const clock = new THREE.Clock();
    const clipping: THREE.Plane[] = [];
    renderer.clippingPlanes = clipping;
    const min = new THREE.Vector3().fromArray(assets.manifest.bounds.min),
      max = new THREE.Vector3().fromArray(assets.manifest.bounds.max);
    const box = new THREE.Box3(min, max);
    const center = box.getCenter(new THREE.Vector3()),
      radius = Math.max(box.getSize(new THREE.Vector3()).length(), 1);
    // GPU transforms are float32: at northing 6.6e6 they resolve only 0.5 m, which bands and jitters Gaussian
    // splats. Everything is drawn relative to this whole-metre origin, subtracted in float64. The runtime API
    // (selection points, clip planes, section box, heat-map data) stays in project metres.
    const origin = center.clone().round();
    const section = owned.section = createSectionBox(scene, camera, renderer.domElement, origin, assets.manifest.bounds, clipping);
    const shift = new THREE.Matrix4().makeTranslation(-origin.x, -origin.y, -origin.z);
    const sceneCenter = center.clone().sub(origin);
    let model: Awaited<ReturnType<FragmentsModels["load"]>>;
    model = await core.load(await frag.arrayBuffer(), {
      modelId: assets.manifest.modelVersionId,
      camera,
      clippingPlanes: clipping,
    });
    const modelToProject = new THREE.Matrix4().fromArray(assets.manifest.modelToProject);
    model.object.applyMatrix4(modelToProject);
    model.object.applyMatrix4(shift);
    model.object.updateMatrixWorld(true);
    scene.add(model.object);
    await core.update(true);
    const ids = await model.getItemsIdsWithGeometry();
    const guids = await model.getGuidsByLocalIds(ids);
    const allIds = await model.getLocalIds();
    const allGuids = await model.getGuidsByLocalIds(allIds);
    const idByGuid = new Map(allGuids.flatMap((g, i) => g ? [[g, allIds[i]] as const] : []));
    const renderedIds = new Set(ids);
    const resize = () => {
      const w = Math.max(host.clientWidth, 1),
        h = Math.max(host.clientHeight, 1);
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      // setSize clears the WebGL drawing buffer. Paint immediately even when
      // animation frames are throttled; the regular update refreshes fragment LOD.
      renderer.render(scene, camera);
    };
    const observer = owned.observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();
    const ensure = () => {
      if (disposed) throw Error("Model runtime disposed");
    };
    const local = (guid: string) => {
      const id = idByGuid.get(guid);
      if (id === undefined) throw Error("Unknown IFC GUID: " + guid);
      return id;
    };
    const rendered = (guid: string) => {
      const id = local(guid);
      if (!renderedIds.has(id)) throw Error("IFC element has no renderable geometry: " + guid);
      return id;
    };
    async function fit() {
      ensure();
      const visiblePoints = new THREE.Box3();
      if (!display.model) {
        for (const layer of [scan, results]) {
          if (layer?.visible) visiblePoints.expandByObject(layer);
        }
        if (splat?.visible)
          visiblePoints.union(splat.getBoundingBox(true).applyMatrix4(splat.matrixWorld));
      }
      const target = visiblePoints.isEmpty() ? sceneCenter : visiblePoints.getCenter(new THREE.Vector3());
      const distance = visiblePoints.isEmpty() ? radius : Math.max(visiblePoints.getSize(new THREE.Vector3()).length(), 1);
      await controls.setLookAt(
        target.x + distance,
        target.y - distance,
        target.z + distance,
        target.x,
        target.y,
        target.z,
        false,
      );
      await core.update(true);
    }
    const tick = () => {
      if (disposed) return;
      const delta = clock.getDelta();
      const forward = Number(navigationKeys.has("w")) - Number(navigationKeys.has("s"));
      const side = Number(navigationKeys.has("d")) - Number(navigationKeys.has("a"));
      const vertical = Number(navigationKeys.has("e")) - Number(navigationKeys.has("q"));
      if (forward || side || vertical) {
        const target = controls.getTarget(new THREE.Vector3());
        const baseSpeed = Math.max(camera.position.distanceTo(target) * 0.15, radius * 0.002, 0.02);
        const distance = baseSpeed * Math.min(delta, 0.05) *
          (navigationKeys.has("shift") ? 3 : 1) / Math.hypot(forward, side, vertical);
        if (forward) void controls.forward(forward * distance, false);
        if (side) void controls.truck(side * distance, 0, false);
        if (vertical) void controls.elevate(vertical * distance, false);
      }
      controls.update(delta);
      section.sizeGrips();
      void core.update();
      renderer.render(scene, camera);
      frame = requestAnimationFrame(tick);
    };
    tick();
    await fit();
    const disposePoints = (points?: THREE.Points) => {
      if (!points) return;
      scene.remove(points);
      points.geometry.dispose();
      (points.material as THREE.Material).dispose();
    };
    // Layers drawn in the scan frame are placed by the scan-to-project matrix, then moved to the render origin.
    const place = (layer: THREE.Object3D, matrix: ArrayLike<number>) => {
      layer.matrix.fromArray(matrix).premultiply(shift);
      if (layer === scan) layer.matrix.multiply(new THREE.Matrix4().makeTranslation(scanAnchor.x, scanAnchor.y, scanAnchor.z));
      layer.matrixAutoUpdate = false;
      layer.updateMatrixWorld(true);
    };
    // Scan points stay in the scan frame. Result points are project metres, so the origin is removed in
    // float64 before the float32 cast; casting first would quantise them to 0.5 m at northing 6.6e6.
    const points = (data: {
      positions: Float32Array | Float64Array;
      colors?: Float32Array;
    }, projectMetres: boolean) => {
      const offset = projectMetres ? origin.toArray() : scanAnchor.toArray();
      const positions = new Float32Array(data.positions.length);
      for (let i = 0; i < positions.length; i++)
        positions[i] = data.positions[i] - offset[i % 3];
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      if (data.colors)
        g.setAttribute("color", new THREE.BufferAttribute(data.colors, 3));
      const p = new THREE.Points(
        g,
        new THREE.PointsMaterial({
          size: display.pointSize,
          color: data.colors ? 0xffffff : 0x6ad4e0,
          vertexColors: !!data.colors,
        }),
      );
      scene.add(p);
      return p;
    };
    let scanPicking = false;
    let scanSelected = false;
    let scanTool: ScanTool | null = null;
    let initialAlignment = alignment.slice();
    const updateScanHighlight = () => {
      if (scan) {
        const material = scan.material as THREE.PointsMaterial;
        material.color.set(scanSelected ? 0xffb03b : material.vertexColors ? 0xffffff : 0x6ad4e0);
      }
      splat?.recolor.setRGB(1, scanSelected ? 0.65 : 1, scanSelected ? 0.25 : 1);
    };
    const emitScan = (event: ScanTransformEvent) => scanListeners.forEach(listener => listener(event));
    const scanCenter = () => {
      if (!scan) throw Error("Scan preview is not ready");
      scan.geometry.computeBoundingBox();
      if (!scan.geometry.boundingBox || scan.geometry.boundingBox.isEmpty()) throw Error("Scan preview is empty");
      return scan.geometry.boundingBox.clone().applyMatrix4(scan.matrixWorld).getCenter(new THREE.Vector3());
    };
    const showScanTool = () => scanTransform.show(scanSelected ? scanTool : null, scanSelected && scanTool ? scanCenter() : undefined);
    const deltaAlignment = (delta: THREE.Matrix4) =>
      shift.clone().invert().multiply(delta).multiply(shift).multiply(new THREE.Matrix4().fromArray(initialAlignment)).toArray();
    const scanTransform = owned.scanTransform = createScanTransform(scene, camera, renderer.domElement, {
      start() {
        initialAlignment = alignment.slice();
        emitScan({ type: "start" });
      },
      change(delta) {
        const matrix = deltaAlignment(delta);
        for (const layer of [scan, splat]) if (layer) place(layer, matrix);
      },
      commit(delta) {
        const matrix = deltaAlignment(delta);
        if (matrix.every((value, i) => Math.abs(value - initialAlignment[i]) < 1e-10)) {
          emitScan({ type: "cancel" });
        } else {
          emitScan({ type: "commit", matrix });
        }
      },
      cancel() {
        for (const layer of [scan, splat]) if (layer) place(layer, initialAlignment);
        if (!disposed) emitScan({ type: "cancel" });
      },
    });
    const runtime: ModelRuntime = {
      async getNavigation() {
        ensure();
        const structure = await model.getSpatialStructure();
        const data = await model.getItemsData(allIds, { attributesDefault: true });
        const properties = new Map(allIds.map((id, i) => [id, data[i]]));
        const guidById = new Map(allIds.map((id, i) => [id, allGuids[i]]));
        const included = new Set<string>();
        const node = (item: {localId: number | null; category: string | null; children?: any[]}): NavigationNode[] => {
          const children = (item.children ?? []).flatMap(node);
          const guid = item.localId === null ? null : guidById.get(item.localId);
          if (!guid) return children;
          included.add(guid);
          const attrs: any = properties.get(item.localId!);
          return [{ guid, name: String(attrs?.Name?.value ?? ""), type: String(attrs?._category?.value ?? attrs?._category ?? item.category ?? "UNKNOWN"), renderable: renderedIds.has(item.localId!), children }];
        };
        const roots = node(structure);
        if (roots.length !== 1) throw Error("Expected one IFC project navigation root");
        // IFC permits represented entities without a spatial containment relationship.
        // Retain their real GUIDs in navigation without inventing containment metadata.
        for (let i = 0; i < ids.length; i++) {
          if (guids[i] && !included.has(guids[i]!)) roots[0].children.push(...node({localId: ids[i], category: null}));
        }
        ensure();
        return roots[0];
      },
      async select(guid) {
        await selectGuid(guid);
      },
      async focus(guid) {
        ensure();
        const geometry = await model.getItemsGeometry(
          [rendered(guid)],
          0 /* CurrentLod.GEOMETRY */,
        );
        const bounds = new THREE.Box3();
        for (const g of geometry[0])
          if (g.positions) {
            const matrix = shift
              .clone()
              .multiply(modelToProject)
              .multiply(new THREE.Matrix4().copy(g.transform));
            for (let i = 0; i < g.positions.length; i += 3)
              bounds.expandByPoint(
                new THREE.Vector3(
                  g.positions[i],
                  g.positions[i + 1],
                  g.positions[i + 2],
                ).applyMatrix4(matrix),
              );
          }
        // fitToBox snaps to a cardinal axis, making thin slabs edge-on.
        // A bounding sphere keeps the user's current viewing direction.
        await controls.fitToSphere(bounds.getBoundingSphere(new THREE.Sphere()), false);
        await core.update(true);
      },
      async isolate(guid) {
        ensure();
        const selected = guid === null ? null : rendered(guid);
        await model.resetVisible();
        if (selected !== null) {
          await model.setVisible(undefined, false);
          await model.setVisible([selected], true);
        }
        isolatedGuid = guid;
        for (const child of surface?.children ?? []) child.visible = guid === null || child.userData.guid === guid;
        await core.update(true);
      },
      async setSectionBox(bounds) {
        ensure();
        section.setBounds(bounds);
        await core.update(true);
      },
      async setSectionTool(tool, interactive = true) {
        ensure();
        section.setTool(tool, interactive);
        await core.update(true);
      },
      getAnalysisMesh() {
        ensure();
        return {
          positions: mesh.positions.slice(),
          indices: mesh.indices.slice(),
          triangleElements: mesh.triangleElements.slice(),
          elements: mesh.elements.map((x) => ({ ...x })),
        };
      },
      dispose,
      onSelection(callback) {
        ensure();
        listeners.add(callback);
        return () => listeners.delete(callback);
      },
      onScanTransform(callback) {
        ensure();
        scanListeners.add(callback);
        return () => scanListeners.delete(callback);
      },
      selectScan(enabled) {
        ensure();
        scanPicking = enabled;
        scanSelected = false;
        scanTool = null;
        updateScanHighlight();
        showScanTool();
      },
      selectScanFromList() {
        ensure();
        if (!scan) throw Error("Scan preview is not ready");
        scanPicking = false;
        scanSelected = true;
        updateScanHighlight();
        emitScan({ type: "selected" });
      },
      setScanTool(tool) {
        ensure();
        scanTool = tool;
        showScanTool();
      },
      async getProperties(guid) {
        ensure();
        return (
          await model.getItemsData([local(guid)], {
            attributesDefault: true,
            relationsDefault: { attributes: true, relations: false },
          })
        )[0];
      },
      setScan(data) {
        ensure();
        scanTransform.show(null);
        if (!data) {
          scanSelected = false;
          scanTool = null;
        }
        disposePoints(scan);
        scanAnchor = data?.positions.length ? new THREE.Vector3().fromArray(data.positions).round() : new THREE.Vector3();
        scan = data ? points(data, false) : undefined;
        if (scan) {
          scan.visible = display.scan;
          place(scan, data?.matrix ?? alignment);
          if (scanSelected && scanTool) showScanTool();
        }
        updateScanHighlight();
      },
      setAlignment(matrix) {
        ensure();
        if (matrix.length !== 16 || !matrix.every(Number.isFinite))
          throw Error("Alignment requires finite column-major 4x4 matrix");
        alignment = matrix.slice();
        for (const layer of [scan, splat]) if (layer) place(layer, matrix);
        if (scanSelected && scanTool) showScanTool();
      },
      async setSplat(file) {
        ensure();
        const request = ++splatRequest;
        disposeSplat();
        if (!file) return null;
        const { SparkRenderer, SplatMesh } = await import("@sparkjsdev/spark");
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (disposed || request !== splatRequest) return null;
        if (!spark) {
          spark = new SparkRenderer({ renderer });
          enableSplatClipping(spark.material);
          scene.add(spark);
        }
        // Float32 centres: the default float16 storage snaps a 30 m scan to ~1.6 cm steps and can stripe.
        const next = new SplatMesh({ fileBytes: bytes, fileName: file.name, extSplats: true });
        try {
          await next.initialized;
        } catch (error) {
          next.dispose();
          throw error;
        }
        if (disposed || request !== splatRequest) {
          next.dispose();
          return null;
        }
        next.visible = display.splat;
        scene.add(next);
        place(next, alignment);
        splat = next;
        updateScanHighlight();
        return { count: next.splats?.getNumSplats() ?? 0 };
      },
      setResults(data) {
        ensure();
        disposePoints(results);
        results = data ? points(data, true) : undefined;
        if (results) results.visible = display.results;
      },
      setSurfaceHeatmap(data, range) {
        ensure();
        disposeSurface();
        model.object.visible = display.model;
        if (!data) return;
        if (data.positions.length !== data.distancesMm.length * 9 || data.elementIndices.length !== data.distancesMm.length)
          throw Error('Invalid surface heat map layout');
        const colours = heatColours(data.distancesMm, range, 3);
        const byElement = new Map<number, number[]>();
        for (let i=0;i<data.elementIndices.length;i++) {
          const element=data.elementIndices[i];
          if (!mesh.elements[element]) throw Error('Unknown surface heat map element');
          if (!byElement.has(element)) byElement.set(element, []);
          byElement.get(element)!.push(i);
        }
        surface = new THREE.Group();
        for (const [element, patches] of byElement) {
          // A local anchor retains useful GPU precision for shifted project coordinates.
          const anchor = new THREE.Vector3().fromArray(data.positions, patches[0]*9);
          const p = new Float32Array(patches.length*9), c = new Float32Array(patches.length*9);
          patches.forEach((patch,i)=>{
            for(let j=0;j<9;j++)p[i*9+j]=data.positions[patch*9+j]-anchor.getComponent(j%3);
            c.set(colours.subarray(patch*9,patch*9+9),i*9);
          });
          const geometry=new THREE.BufferGeometry();
          geometry.setAttribute('position',new THREE.BufferAttribute(p,3));
          geometry.setAttribute('color',new THREE.BufferAttribute(c,3));
          const material=new THREE.MeshBasicMaterial({vertexColors:true,side:THREE.DoubleSide,toneMapped:false});
          const object=new THREE.Mesh(geometry,material);
          object.position.copy(anchor).sub(origin);
          object.userData.guid=mesh.elements[element].guid;
          object.visible=isolatedGuid===null || isolatedGuid===object.userData.guid;
          surface.add(object);
        }
        surface.visible=display.model;
        scene.add(surface);
        surface.updateMatrixWorld(true);
        model.object.visible=false;
      },
      setDisplay(options) {
        ensure();
        Object.assign(display, options);
        if (options.model !== undefined) {
          model.object.visible = options.model && !surface;
          if (surface) surface.visible=options.model;
        }
        if (scan && options.scan !== undefined) scan.visible = options.scan;
        if (results && options.results !== undefined)
          results.visible = options.results;
        if (splat && options.splat !== undefined) splat.visible = options.splat;
        for (const p of [scan, results])
          if (p && options.pointSize)
            (p.material as THREE.PointsMaterial).size = options.pointSize;
      },
      async preset(view) {
        ensure();
        const direction =
          view === "top"
            ? new THREE.Vector3(0, -0.001, 1)
            : view === "front"
              ? new THREE.Vector3(0, -1, 0)
              : view === "side"
                ? new THREE.Vector3(1, 0, 0)
                : view === "interior"
                  ? new THREE.Vector3(0.1, -0.1, 0.05)
                  : new THREE.Vector3(1, -1, 1);
        const eye = sceneCenter.clone().addScaledVector(direction, radius);
        await controls.setLookAt(
          eye.x,
          eye.y,
          eye.z,
          sceneCenter.x,
          sceneCenter.y,
          sceneCenter.z,
          false,
        );
        await core.update(true);
      },
      async setCategoryColors(enabled) {
        ensure();
        await model.resetColor(undefined);
        if (enabled) {
          const colors = ["#aec6cf", "#f1c27d", "#b7c9a8", "#c9b1dd"];
          let n = 0;
          for (const type of Object.keys(assets.manifest.counts.classes)) {
            const selected = mesh.elements
              .filter((e) => e.type === type)
              .map((e) => local(e.guid));
            await model.setColor(
              selected,
              new THREE.Color(colors[n++ % colors.length]),
            );
          }
        }
        await core.update(true);
      },
      fit,
    };
    async function selectGuid(guid: string, point?: number[]) {
      ensure();
      const id = local(guid);
      await model.resetColor(undefined);
      if (renderedIds.has(id)) await model.setColor([id], new THREE.Color("#ffb03b"));
      if (disposed) return;
      listeners.forEach((cb) =>
        cb({
          projectId: assets.manifest.projectId,
          modelVersionId: assets.manifest.modelVersionId,
          guid,
          point,
        }),
      );
      await core.update(true);
    }
    async function pick(event: MouseEvent) {
      if (disposed) return;
      if (!pickModelElements && !scanPicking && !scanSelected) return;
      let scanHit: THREE.Intersection | undefined;
      if ((scanPicking || scanSelected) && scan) {
        const rect = renderer.domElement.getBoundingClientRect();
        const raycaster = new THREE.Raycaster();
        raycaster.setFromCamera(new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2), camera);
        const candidates = splat?.visible ? [splat] : scan?.visible ? [scan] : [];
        raycaster.params.Points!.threshold = Math.max(radius / 500, 0.02);
        scanHit = raycaster.intersectObjects(candidates).find(item => clipping.every(plane => plane.distanceToPoint(item.point) >= 0));
      }
      let modelHit: { guid?: string; point: THREE.Vector3 } | undefined;
      if (display.model && surface?.visible) {
        const rect=renderer.domElement.getBoundingClientRect();
        const raycaster=new THREE.Raycaster();
        raycaster.setFromCamera(new THREE.Vector2((event.clientX-rect.left)/rect.width*2-1,-(event.clientY-rect.top)/rect.height*2+1),camera);
        const hit=raycaster.intersectObjects(surface.children).find(hit=>hit.object.visible && clipping.every(plane=>plane.distanceToPoint(hit.point)>=0));
        if (hit) modelHit = {guid: hit.object.userData.guid, point: hit.point};
      } else if (display.model && !surface) {
        const result = await model.raycast({
          camera,
          mouse: new THREE.Vector2(event.clientX, event.clientY),
          dom: renderer.domElement,
        });
        if (result && !disposed && display.model) {
          const guid = pickModelElements ? guids[ids.indexOf(result.localId)] : undefined;
          if (guid || !pickModelElements) modelHit = {guid: guid || undefined, point: result.point};
        }
      }
      if (disposed) return;
      if (scanHit && (scanPicking || scanSelected) &&
          (!modelHit || scanHit.distance < camera.position.distanceTo(modelHit.point))) {
        if (!scanSelected) {
          scanPicking = false;
          scanSelected = true;
          updateScanHighlight();
          emitScan({ type: "selected" });
        }
      } else if (modelHit) {
        if (scanSelected) {
          scanSelected = false;
          scanPicking = true;
          scanTool = null;
          updateScanHighlight();
          showScanTool();
          emitScan({ type: "deselected" });
        }
        if (pickModelElements && modelHit.guid)
          await selectGuid(modelHit.guid, modelHit.point.clone().add(origin).toArray());
      }
    }
    renderer.domElement.addEventListener("click", pick);
    owned.removePick = () => renderer.domElement.removeEventListener("click", pick);
    return runtime;
  } catch (error) {
    await dispose();
    throw error;
  }
}
