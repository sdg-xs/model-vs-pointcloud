import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

export function createViewer(host, onPick) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#f0f5fc");
  const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000000);
  camera.up.set(0, 0, 1);
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.localClippingEnabled = true;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.domElement.setAttribute("aria-label", "Interactive 3D geometry");
  host.append(renderer.domElement);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8b9aaf, 2.6));
  const light = new THREE.DirectionalLight(0xffffff, 2);
  light.position.set(1, -2, 4);
  scene.add(light);
  const group = new THREE.Group();
  scene.add(group);
  let data,
    model,
    cloud,
    measurements,
    marker,
    highlight,
    region,
    mode = "inspect",
    diagonal = 10,
    clipZ = null, isolated = null, categoryColors = true, faceMap = [];
  const clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
  const palette = ["#7c9fb5", "#b4c7d5", "#bba88d", "#9fb8a4", "#91a6cd", "#c2a0ad", "#a9a1be", "#b7b99a"];
  const offset = new THREE.Vector3(),
    transform = new THREE.Matrix4();
  const ray = new THREE.Raycaster();
  const vector = (point) => new THREE.Vector3(...point);
  function dispose(object) {
    if (!object) return;
    group.remove(object);
    object.traverse((child) => {
      child.geometry?.dispose();
      if (Array.isArray(child.material))
        child.material.forEach((m) => m.dispose());
      else child.material?.dispose();
    });
  }
  function positions(points, matrix) {
    const array = new Float32Array(points.length * 3),
      v = new THREE.Vector3();
    points.forEach((point, i) => {
      v.fromArray(point);
      if (matrix) v.applyMatrix4(matrix);
      v.sub(offset).toArray(array, i * 3);
    });
    return new THREE.BufferAttribute(array, 3);
  }
  function pointsObject(points, colour, matrix) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", positions(points, matrix));
    const object = new THREE.Points(
      geometry,
      new THREE.PointsMaterial({
        color: colour,
        size: 3,
        sizeAttenuation: false,
      }),
    );
    group.add(object);
    return object;
  }
  function clear() {
    [...group.children].forEach(dispose);
    model = cloud = measurements = marker = highlight = region = null;
    data = null;
    isolated = null; clipZ = null; renderer.clippingPlanes = [];
    host.querySelector("#viewer-empty").hidden = false;
  }
  function load(value) {
    clear();
    data = value;
    offset.copy(
      vector(value.model.bounds[0])
        .add(vector(value.model.bounds[1]))
        .multiplyScalar(0.5),
    );
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", positions(value.model.vertices));
    geometry.setIndex(value.model.faces.flat());
    geometry.computeVertexNormals();
    const classes = [...new Set(value.model.elements.map((e) => e.type))].sort();
    const materials = classes.map((type, i) => new THREE.MeshStandardMaterial({
        color: categoryColors ? palette[i % palette.length] : 0xaebfce,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.72,
        roughness: 0.8,
        metalness: 0,
        depthWrite: false,
      }));
    model = new THREE.Mesh(geometry, materials);
    model.userData.classes = classes;
    rebuildModel();
    group.add(model);
    setAlignment(value.alignment.matrix);
    fit();
    host.querySelector("#viewer-empty").hidden = true;
  }
  function setAlignment(matrix) {
    transform.set(...matrix.flat());
    dispose(cloud);
    cloud = data ? pointsObject(data.scan.points, 0x1769e0, transform) : null;
  }
  function setResults(result) {
    dispose(measurements);
    measurements = null;
    if (!result) return;
    measurements = pointsObject(result.points, 0xffffff);
    const colors = new Float32Array(result.points.length * 3),
      c = new THREE.Color();
    result.distances_mm.forEach((distance, i) => {
      c.set(distance > result.tolerance_mm ? "#f04438" : "#12b76a");
      c.toArray(colors, i * 3);
    });
    measurements.geometry.setAttribute(
      "color",
      new THREE.BufferAttribute(colors, 3),
    );
    measurements.material.vertexColors = true;
    measurements.material.size = 5;
    measurements.material.needsUpdate = true;
  }
  function visibility(modelVisible, cloudVisible, resultsVisible) {
    if (model) model.visible = modelVisible;
    if (highlight) highlight.visible = modelVisible;
    if (cloud) cloud.visible = cloudVisible;
    if (measurements) measurements.visible = resultsVisible;
  }
  function fit() {
    const box = new THREE.Box3();
    [model, cloud, measurements]
      .filter((x) => x?.visible)
      .forEach((x) => box.expandByObject(x));
    if (box.isEmpty()) return;
    if (clipZ !== null) box.max.z = Math.min(box.max.z, clipZ - offset.z);
    if (box.isEmpty()) return;
    frame(box);
  }
  function frame(box, direction = new THREE.Vector3(1, -1, 0.8)) {
    const centre = box.getCenter(new THREE.Vector3());
    diagonal = Math.max(box.getSize(new THREE.Vector3()).length(), 1);
    controls.target.copy(centre);
    const aspect = Math.max(camera.aspect, 0.3),
      distance =
        diagonal /
        (2 *
          Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) *
          Math.min(aspect, 1));
    camera.position
      .copy(centre)
      .add(
        direction.clone().normalize()
          .multiplyScalar(distance * 1.12),
      );
    camera.near = Math.max(diagonal / 10000, 0.001);
    camera.far = Math.max(distance * 20, diagonal * 100);
    camera.updateProjectionMatrix();
    controls.update();
    ray.params.Points.threshold = diagonal * 0.006;
  }
  function selectPoint(point, elementIndex) {
    dispose(marker);
    dispose(highlight);
    marker = highlight = null;
    if (point) {
      marker = new THREE.Mesh(
        new THREE.SphereGeometry(diagonal * 0.005, 12, 8),
        new THREE.MeshBasicMaterial({ color: 0xff5368, depthTest: false }),
      );
      marker.position.copy(vector(point).sub(offset));
      marker.renderOrder = 9;
      group.add(marker);
    }
    if (elementIndex !== undefined && data) {
      const vertices = [];
      data.model.faces.forEach((face, i) => {
        if (data.model.triangle_elements[i] === elementIndex)
          face.forEach((index) => vertices.push(data.model.vertices[index]));
      });
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", positions(vertices));
      highlight = new THREE.Mesh(
        geometry,
        new THREE.MeshBasicMaterial({
          color: 0x1769e0,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.36,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -1,
        }),
      );
      highlight.visible = model?.visible ?? true;
      group.add(highlight);
    }
  }
  function setRegion(bounds) {
    dispose(region);
    region = null;
    if (!bounds || !data) return;
    const box = new THREE.Box3(
      vector(bounds[0]).sub(offset),
      vector(bounds[1]).sub(offset),
    );
    region = new THREE.Box3Helper(box, 0x1769e0);
    group.add(region);
  }
  function rebuildModel() {
    const indices = []; faceMap = [];
    model.geometry.clearGroups();
    data.model.faces.forEach((face, i) => {
      const element = data.model.elements[data.model.triangle_elements[i]];
      if (isolated && element.guid !== isolated) return;
      const materialIndex = model.userData.classes.indexOf(element.type);
      const last = model.geometry.groups.at(-1);
      if (last?.materialIndex === materialIndex) last.count += 3;
      else model.geometry.addGroup(indices.length, 3, materialIndex);
      indices.push(...face); faceMap.push(i);
    });
    model.geometry.setIndex(indices);
    model.geometry.computeBoundingBox();
    // Bounding boxes must reflect the visible index subset rather than all retained vertices.
    if (isolated) {
      const box = new THREE.Box3();
      for (const i of indices) box.expandByPoint(new THREE.Vector3().fromBufferAttribute(model.geometry.attributes.position, i));
      model.geometry.boundingBox = box;
    }
  }
  function setClip(value) {
    clipZ = Number.isFinite(value) ? value : null;
    clipPlane.constant = (clipZ ?? 0) - offset.z;
    renderer.clippingPlanes = clipZ === null ? [] : [clipPlane];
  }
  function focusGuid(guid) {
    const index = data?.model.elements.findIndex((e) => e.guid === guid);
    if (index === undefined || index < 0) return;
    selectPoint(null, index);
    const box = new THREE.Box3().setFromObject(highlight);
    if (clipZ !== null) box.max.z = Math.min(box.max.z, clipZ - offset.z);
    if (!box.isEmpty()) frame(box);
  }
  function preset(name) {
    if (!data) return;
    const box = new THREE.Box3(vector(data.model.bounds[0]).sub(offset), vector(data.model.bounds[1]).sub(offset));
    if (name === "top") frame(box, new THREE.Vector3(0, -0.001, 1));
    else if (name === "interior") {
      const centre = box.getCenter(new THREE.Vector3());
      centre.z = box.min.z + box.getSize(new THREE.Vector3()).z * .35;
      camera.position.copy(centre);
      controls.target.copy(centre).add(new THREE.Vector3(0, 1, 0));
      camera.near = .01; camera.updateProjectionMatrix(); controls.update();
    } else frame(box);
  }
  let down;
  renderer.domElement.addEventListener("pointerdown", (event) => {
    down = [event.clientX, event.clientY];
  });
  renderer.domElement.addEventListener("pointerup", (event) => {
    if (
      !data ||
      !down ||
      Math.hypot(event.clientX - down[0], event.clientY - down[1]) > 5 ||
      event.button !== 0
    )
      return;
    const rect = host.getBoundingClientRect();
    ray.setFromCamera(
      new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        (-(event.clientY - rect.top) / rect.height) * 2 + 1,
      ),
      camera,
    );
    const candidates =
      mode === "source"
        ? [cloud]
        : mode === "target"
          ? [model]
          : [measurements, model];
    const hits = ray.intersectObjects(
      candidates.filter((object) => object?.visible),
      false,
    ).filter((hit) => {
      const point = hit.object.isPoints ? new THREE.Vector3().fromBufferAttribute(hit.object.geometry.attributes.position, hit.index) : hit.point;
      return clipZ === null || point.z + offset.z <= clipZ + 1e-7;
    });
    if (!hits.length) return;
    // Measurement picking wins over the translucent model when a measured point is under the cursor.
    const hit =
      mode === "inspect"
        ? hits.find((h) => h.object === measurements) || hits[0]
        : hits[0];
    if (hit.object === measurements) {
      onPick({ kind: "sample", index: hit.index });
      return;
    }
    if (hit.object === cloud) {
      // Invert the accepted cloud transform after restoring the renderer-only origin offset.
      const displayed = new THREE.Vector3()
        .fromBufferAttribute(cloud.geometry.attributes.position, hit.index)
        .add(offset);
      const point = displayed
        .applyMatrix4(transform.clone().invert())
        .toArray();
      onPick({ kind: "source", point });
      return;
    }
    const point = hit.point.clone().add(offset).toArray(),
      elementIndex = data.model.triangle_elements[faceMap[hit.faceIndex]];
    selectPoint(point, elementIndex);
    onPick({
      kind: mode === "target" ? "target" : "element",
      point,
      elementIndex,
      element: data.model.elements[elementIndex],
    });
  });
  const resize = new ResizeObserver(() => {
    const { width, height } = host.getBoundingClientRect();
    renderer.setSize(width, height);
    camera.aspect = width / Math.max(height, 1);
    camera.updateProjectionMatrix();
  });
  resize.observe(host);
  renderer.setAnimationLoop(() => {
    controls.update();
    renderer.render(scene, camera);
  });
  return {
    clear,
    load,
    setAlignment,
    setResults,
    visibility,
    fit,
    focusGuid,
    preset,
    setClip,
    isolateGuid: (guid) => { if (!data) return; isolated = guid; rebuildModel(); },
    categoryColors: (enabled) => {
      categoryColors = enabled;
      model?.material.forEach((material, i) => material.color.set(enabled ? palette[i % palette.length] : 0xaebfce));
    },
    selectGuid: (guid) => { const index = data?.model.elements.findIndex((e) => e.guid === guid); selectPoint(null, index >= 0 ? index : undefined); },
    selectPoint,
    setRegion,
    setMode: (value) => {
      mode = value;
    },
    clearSelection: () => selectPoint(null),
  };
}
