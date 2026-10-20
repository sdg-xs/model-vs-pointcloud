import * as THREE from "three";
import { FragmentsModels } from "@thatopen/fragments";
import CameraControls from "camera-controls";
import { readArtifact } from "../api/development-client";
import {
  importerPackages as packages,
  importerSettings as settings,
} from "./config";
import { heatColours } from '../heatmap/colours';
import type {
  AnalysisMesh,
  ModelManifest,
  PreparedModelAssets,
  ModelAssetSet,
  ModelRuntime,
  ModelSelection,
  NavigationNode,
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
const activeImports = new Map<string, () => void>();
function aborted() {
  return new DOMException("Model import cancelled", "AbortError");
}
export async function importModel(
  file: File,
  options: {
    projectId: string;
    signal: AbortSignal;
    onProgress: (p: number) => void;
  },
): Promise<PreparedModelAssets> {
  if (file.size > 256 * 1024 * 1024) throw Error("IFC exceeds 256 MiB limit");
  if (options.signal.aborted) throw aborted();
  activeImports.get(options.projectId)?.();
  const worker = new Worker("/model-import-worker.js", { type: "module" });
  let cancelled = false;
  let rejectPending: (e: unknown) => void = () => {};
  const cancel = () => {
    cancelled = true;
    worker.terminate();
    rejectPending(aborted());
  };
  activeImports.set(options.projectId, cancel);
  options.signal.addEventListener("abort", cancel, { once: true });
  let core: FragmentsModels | undefined;
  try {
    const ifc = new Blob([await file.arrayBuffer()]);
    const sourceSha256 = await sha256(ifc);
    const modelVersionId = await sha256(
      new Blob([sourceSha256 + JSON.stringify({ packages, settings })]),
    );
    if (cancelled) throw aborted();
    const converted: any = await new Promise((resolve, reject) => {
      rejectPending = reject;
      worker.onerror = (e) => reject(Error(e.message));
      worker.onmessage = ({ data }) => {
        if (data.error) reject(Error(data.error));
        else if (data.fragments) resolve(data);
        else options.onProgress(Math.min(0.8, data.progress * 0.8));
      };
      ifc.arrayBuffer().then((bytes) =>
        worker.postMessage({
          bytes: new Uint8Array(bytes),
          id: modelVersionId,
        }),
      );
    });
    worker.terminate();
    if (cancelled) throw aborted();
    const fragments = new Blob([converted.fragments]);
    if (fragments.size > 256 * 1024 * 1024)
      throw Error("Fragments exceeds 256 MiB limit");
    core = new FragmentsModels("/fragments-worker.mjs", { maxWorkers: 2 });
    const model = await core.load(converted.fragments, {
      modelId: modelVersionId,
      camera: new THREE.PerspectiveCamera(),
    });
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
        const elementIndex = elements.length;
        elements.push({
          guid: item.guid,
          type,
          name: String(data?.Name?.value ?? ""),
        });
        for (const g of geometries[i] ?? []) {
          if (!g.positions || !g.indices)
            throw Error("Full-resolution geometry missing for " + item.guid);
          const transform = projectMatrix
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
    const p = new Float64Array(positions),
      ix = new Uint32Array(indices),
      te = new Uint32Array(triangleElements);
    const mesh = new Blob([p.buffer, ix.buffer, te.buffer]);
    if (mesh.size > 256 * 1024 * 1024)
      throw Error("Analysis mesh exceeds 256 MiB limit");
    const files = { ifc, fragments, mesh };
    const artifacts: any = {};
    for (const [key, blob] of Object.entries(files))
      artifacts[key] = { sha256: await sha256(blob), byteLength: blob.size };
    const classes: Record<string, number> = {};
    for (const e of elements) classes[e.type] = (classes[e.type] ?? 0) + 1;
    const manifest: ModelManifest = {
      schemaVersion: 1,
      projectId: options.projectId,
      modelVersionId,
      sourceSha256,
      importer: { packages, settings },
      sourceUnits: converted.units,
      modelToProject: projectMatrix.toArray(),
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
    worker.terminate();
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
  const display = { model: true, scan: true, results: true, pointSize: 0.025 };
  let alignment: number[] = new THREE.Matrix4().toArray();
  const owned: {
    renderer?: THREE.WebGLRenderer;
    controls?: CameraControls;
    observer?: ResizeObserver;
    removePick?: () => void;
  } = {};
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(frame);
    owned.observer?.disconnect();
    owned.removePick?.();
    owned.controls?.dispose();
    disposeSurface();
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
    host.append(renderer.domElement);
    const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1e9);
    camera.up.set(0, 0, 1);
    const controls = owned.controls = new CameraControls(camera, renderer.domElement);
    const clock = new THREE.Clock();
    const clipping: THREE.Plane[] = [];
    let model: Awaited<ReturnType<FragmentsModels["load"]>>;
    model = await core.load(await frag.arrayBuffer(), {
      modelId: assets.manifest.modelVersionId,
      camera,
      clippingPlanes: clipping,
    });
    model.object.applyMatrix4(projectMatrix);
    scene.add(model.object);
    await core.update(true);
    const ids = await model.getItemsIdsWithGeometry();
    const guids = await model.getGuidsByLocalIds(ids);
    const allIds = await model.getLocalIds();
    const allGuids = await model.getGuidsByLocalIds(allIds);
    const idByGuid = new Map(allGuids.flatMap((g, i) => g ? [[g, allIds[i]] as const] : []));
    const renderedIds = new Set(ids);
    const min = new THREE.Vector3().fromArray(assets.manifest.bounds.min),
      max = new THREE.Vector3().fromArray(assets.manifest.bounds.max);
    const box = new THREE.Box3(min, max);
    const center = box.getCenter(new THREE.Vector3()),
      radius = Math.max(box.getSize(new THREE.Vector3()).length(), 1);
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
      await controls.setLookAt(
        center.x + radius,
        center.y - radius,
        center.z + radius,
        center.x,
        center.y,
        center.z,
        false,
      );
      await core.update(true);
    }
    const tick = () => {
      if (disposed) return;
      controls.update(clock.getDelta());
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
    const points = (data: {
      positions: Float32Array | Float64Array;
      colors?: Float32Array;
    }) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute(
        "position",
        new THREE.BufferAttribute(new Float32Array(data.positions), 3),
      );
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
            const matrix = projectMatrix
              .clone()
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
      async setClip(z) {
        ensure();
        clipping.splice(
          0,
          clipping.length,
          ...(z === null
            ? []
            : [new THREE.Plane(new THREE.Vector3(0, 0, -1), z)]),
        );
        renderer.clippingPlanes = clipping;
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
        disposePoints(scan);
        scan = data ? points(data) : undefined;
        if (scan) scan.visible = display.scan;
        if (scan) {
          scan.matrix.fromArray(data?.matrix ?? alignment);
          scan.matrixAutoUpdate = false;
        }
      },
      setAlignment(matrix) {
        ensure();
        if (matrix.length !== 16 || !matrix.every(Number.isFinite))
          throw Error("Alignment requires finite column-major 4x4 matrix");
        alignment = matrix.slice();
        if (scan) {
          scan.matrix.fromArray(matrix);
          scan.matrixAutoUpdate = false;
          scan.updateMatrixWorld(true);
        }
      },
      setResults(data) {
        ensure();
        disposePoints(results);
        results = data ? points(data) : undefined;
        if (results) results.visible = display.results;
      },
      setSurfaceHeatmap(data, toleranceMm) {
        ensure();
        disposeSurface();
        model.object.visible = display.model;
        if (!data) return;
        if (data.positions.length !== data.distancesMm.length * 9 || data.elementIndices.length !== data.distancesMm.length)
          throw Error('Invalid surface heat map layout');
        const colours = heatColours(data.distancesMm, toleranceMm, 3);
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
          object.position.copy(anchor);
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
        const eye = center.clone().addScaledVector(direction, radius);
        await controls.setLookAt(
          eye.x,
          eye.y,
          eye.z,
          center.x,
          center.y,
          center.z,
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
      if (surface) {
        if (!surface.visible) return;
        const rect=renderer.domElement.getBoundingClientRect();
        const raycaster=new THREE.Raycaster();
        raycaster.setFromCamera(new THREE.Vector2((event.clientX-rect.left)/rect.width*2-1,-(event.clientY-rect.top)/rect.height*2+1),camera);
        const hit=raycaster.intersectObjects(surface.children).find(hit=>hit.object.visible && clipping.every(plane=>plane.distanceToPoint(hit.point)>=0));
        if (hit) await selectGuid(hit.object.userData.guid,hit.point.toArray());
        return;
      }
      const result = await model.raycast({
        camera,
        mouse: new THREE.Vector2(event.clientX, event.clientY),
        dom: renderer.domElement,
      });
      if (result && !disposed) {
        const guid = guids[ids.indexOf(result.localId)];
        if (guid) await selectGuid(guid, result.point.toArray());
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
