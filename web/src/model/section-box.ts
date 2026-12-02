import * as THREE from "three";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import type { ModelManifest, SectionTool } from "./contracts";

type Bounds = ModelManifest["bounds"];

/** All geometry and pointer math here use the same origin-shifted frame as the renderer. */
export function createSectionBox(scene: THREE.Scene, camera: THREE.PerspectiveCamera, canvas: HTMLCanvasElement,
  origin: THREE.Vector3, initial: Bounds, clipping: THREE.Plane[]) {
  const pose = new THREE.Group();
  const half = new THREE.Vector3();
  const outline = new THREE.Box3Helper(new THREE.Box3(), 0x66c9ff);
  const gripGeometry = new THREE.SphereGeometry(1, 16, 12);
  const gripMaterial = new THREE.MeshBasicMaterial({ color: 0x86eaff, depthTest: false, depthWrite: false });
  const grips = Array.from({ length: 6 }, () => {
    const grip = new THREE.Mesh(gripGeometry, gripMaterial);
    grip.renderOrder = 1001;
    return grip;
  });
  pose.add(outline, ...grips);
  const rotation = new TransformControls(camera);
  rotation.setMode("rotate");
  rotation.setSpace("local");
  rotation.setSize(0.85);
  const rings = rotation.getHelper();
  scene.add(pose, rings);
  // Guides must not disappear behind, or be clipped by, the faces they control.
  for (const root of [pose, rings]) root.traverse(object => {
    if (!(object instanceof THREE.Mesh || object instanceof THREE.Line)) return;
    const materials: THREE.Material[] = [object.material].flat();
    for (const material of materials) {
      material.depthWrite = false;
      material.onBeforeCompile = shader => {
        shader.fragmentShader = shader.fragmentShader.replace("#include <clipping_planes_fragment>", "");
      };
    }
  });
  const axes = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
  const planes = grips.map(() => new THREE.Plane());
  let tool: SectionTool | null = null;
  const update = () => {
    outline.box.min.copy(half).negate();
    outline.box.max.copy(half);
    for (const [i, grip] of grips.entries()) {
      const axis = Math.floor(i / 2), sign = i % 2 ? 1 : -1;
      grip.position.copy(axes[axis]).multiplyScalar(sign * half.getComponent(axis));
      const n = planes[i].normal.copy(axes[axis]).multiplyScalar(-sign).applyQuaternion(pose.quaternion);
      planes[i].constant = half.getComponent(axis) - n.dot(pose.position);
    }
    pose.updateMatrixWorld(true);
  };
  const setBounds = (bounds: Bounds) => {
    if (bounds.min.length !== 3 || bounds.max.length !== 3 || ![...bounds.min, ...bounds.max].every(Number.isFinite)
        || bounds.min.some((v, i) => v >= bounds.max[i]))
      throw Error("Section box needs a finite minimum below the maximum on each axis");
    const min = new THREE.Vector3().fromArray(bounds.min).sub(origin);
    half.fromArray(bounds.max).sub(origin).sub(min).multiplyScalar(0.5);
    pose.position.copy(min).add(half);
    pose.quaternion.identity();
    update();
  };
  const min = initial.min.map(n => Math.floor(n * 100) / 100);
  setBounds({ min, max: initial.max.map((n, i) => Math.max(min[i] + 0.01, Math.ceil(n * 100) / 100)) });
  pose.visible = rings.visible = false;
  rotation.addEventListener("objectChange", update);

  const raycaster = new THREE.Raycaster(), pointer = new THREE.Vector2();
  function aim(event: PointerEvent) {
    const rect = canvas.getBoundingClientRect();
    pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2);
    raycaster.setFromCamera(pointer, camera);
    if (tool === "Rotate") rotation.getRaycaster().setFromCamera(pointer, camera);
  }
  const faceHit = () => raycaster.intersectObjects(grips, false)[0]?.object;
  function boxHit() {
    const localRay = raycaster.ray.clone().applyMatrix4(pose.matrixWorld.clone().invert());
    const hit = localRay.intersectBox(outline.box, new THREE.Vector3());
    return hit && pose.localToWorld(hit);
  }
  const viewPoint = new THREE.Vector3(), worldPoint = new THREE.Vector3();
  function metresPerPixel(point: THREE.Vector3) {
    const depth = -viewPoint.copy(point).applyMatrix4(camera.matrixWorldInverse).z;
    return 2 * Math.max(camera.near, depth) * Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV()) / 2) / Math.max(1, canvas.clientHeight);
  }
  function sizeGrips() {
    if (tool !== "Resize") return;
    for (const grip of grips) {
      grip.scale.setScalar(7 * metresPerPixel(worldPoint.copy(grip.position).applyMatrix4(pose.matrixWorld)));
    }
  }
  type Drag = { id: number; x: number; y: number; moved: boolean; move: (e: PointerEvent) => void };
  let drag: Drag | undefined, suppressPick = false;
  function start(event: PointerEvent) {
    if (drag) { event.stopImmediatePropagation(); return; }
    suppressPick = false;
    if (!tool || !event.isPrimary || event.button !== 0) return;
    aim(event);
    const center = pose.position.clone();
    let move: Drag["move"];
    if (tool === "Resize") {
      const grip = faceHit();
      if (!grip) return;
      const index = grips.findIndex(item => item === grip);
      const axis = Math.floor(index / 2), sign = index % 2 ? 1 : -1;
      const normal = axes[axis].clone().multiplyScalar(sign).applyQuaternion(pose.quaternion);
      const face = pose.localToWorld(grip.position.clone());
      const planeNormal = raycaster.ray.direction.clone().addScaledVector(normal, -normal.dot(raycaster.ray.direction));
      const plane = planeNormal.lengthSq() > 0.04
        ? new THREE.Plane().setFromNormalAndCoplanarPoint(planeNormal.normalize(), face) : null;
      const startHit = plane && raycaster.ray.intersectPlane(plane, new THREE.Vector3());
      const length = half.getComponent(axis) * 2;
      const units = metresPerPixel(face);
      move = e => {
        // When looking straight at the face, pull up to move it outward.
        let distance = units * (event.clientY - e.clientY);
        if (plane && startHit) {
          const hit = raycaster.ray.intersectPlane(plane, worldPoint);
          if (!hit) return;
          distance = hit.sub(startHit).dot(normal);
        }
        const delta = Math.max(0.01 - length, distance);
        half.setComponent(axis, (length + delta) / 2);
        pose.position.copy(center).addScaledVector(normal, delta / 2);
        update();
      };
    } else if (tool === "Move") {
      const hit = boxHit();
      if (!hit) return;
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()), hit);
      move = () => {
        const next = raycaster.ray.intersectPlane(plane, new THREE.Vector3());
        if (next) { pose.position.copy(center).add(next.sub(hit)); update(); }
      };
    } else {
      rotation.pointerHover(null);
      if (!rotation.axis) return;
      rotation.pointerDown(null);
      const startRotation = pose.quaternion.clone();
      move = () => {
        rotation.pointerMove(null);
        const selected = rotation.axis;
        const local = selected === "X" || selected === "Y" || selected === "Z";
        const relative = pose.quaternion.clone().multiply(startRotation.clone().invert());
        const freeAxis = new THREE.Vector3(relative.x, relative.y, relative.z);
        const axis = local ? axes[selected === "X" ? 0 : selected === "Y" ? 1 : 2].clone()
          : selected === "E" ? camera.getWorldPosition(new THREE.Vector3()).sub(pose.getWorldPosition(new THREE.Vector3())).normalize()
          : selected === "XYZE" && freeAxis.lengthSq() > 1e-12 ? freeAxis.normalize() : null;
        if (!axis) return;
        const q = pose.quaternion;
        const component = q.x * axis.x + q.y * axis.y + q.z * axis.z;
        if (Math.hypot(component, q.w) < 1e-8) return;
        const angle = 2 * Math.atan2(component, q.w);
        const delta = Math.round(angle / (Math.PI / 2)) * (Math.PI / 2) - angle;
        if (Math.abs(delta) <= THREE.MathUtils.degToRad(5)) {
          const correction = new THREE.Quaternion().setFromAxisAngle(axis, delta);
          if (local) q.multiply(correction);
          else q.premultiply(correction);
          q.normalize();
          update();
        }
      };
    }
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false, move };
    canvas.setPointerCapture(event.pointerId);
    canvas.style.cursor = "grabbing";
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  function motion(event: PointerEvent) {
    if (!tool) return;
    aim(event);
    if (drag) {
      if (event.pointerId === drag.id) {
        if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) >= 3) {
          drag.moved = true;
          suppressPick = true;
        }
        if (drag.moved) drag.move(event);
      }
      event.stopImmediatePropagation();
      return;
    }
    if (event.buttons) return;
    if (tool === "Rotate") rotation.pointerHover(null);
    const hit = tool === "Resize" ? faceHit() : tool === "Move" ? boxHit() : rotation.axis;
    canvas.style.cursor = hit ? "grab" : "";
  }
  function finish() {
    if (drag && canvas.hasPointerCapture(drag.id)) canvas.releasePointerCapture(drag.id);
    drag = undefined;
    if (rotation.dragging) rotation.pointerUp(null);
    canvas.style.cursor = "";
  }
  function end(e: PointerEvent) {
    if (e.pointerId === drag?.id) { finish(); e.stopImmediatePropagation(); }
  }
  function click(e: MouseEvent) {
    if (suppressPick) { suppressPick = false; e.stopImmediatePropagation(); }
  }
  const events = new AbortController();
  const options = { capture: true, signal: events.signal };
  canvas.addEventListener("pointerdown", start, options);
  canvas.addEventListener("pointermove", motion, options);
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"] as const) canvas.addEventListener(name, end, options);
  canvas.addEventListener("click", click, options);

  function show(active: boolean, mode: SectionTool | null) {
    finish();
    tool = mode;
    pose.visible = active;
    for (const grip of grips) grip.visible = mode === "Resize";
    if (mode === "Rotate") rotation.attach(pose);
    else rotation.detach();
    clipping.splice(0, clipping.length, ...(active ? planes : []));
    sizeGrips();
  }
  return {
    setTool(mode: SectionTool | null, interactive = true) { show(mode !== null, interactive ? mode : null); },
    setBounds(bounds: Bounds | null) {
      if (bounds) setBounds(bounds);
      show(bounds !== null, null);
    },
    sizeGrips,
    dispose() {
      events.abort();
      finish();
      rotation.detach();
      rotation.removeEventListener("objectChange", update);
      // Input is routed above, not connected to TransformControls' DOM listeners.
      rings.dispose();
      rings.removeFromParent();
      pose.removeFromParent();
      outline.dispose();
      gripGeometry.dispose();
      gripMaterial.dispose();
      clipping.length = 0;
    },
  };
}
