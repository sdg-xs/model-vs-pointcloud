import * as THREE from "three";
import { TransformControls } from "three/addons/controls/TransformControls.js";

export type ScanTool = "Move" | "Rotate";

export function createScanTransform(
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  canvas: HTMLCanvasElement,
  handlers: {
    start: () => void;
    change: (delta: THREE.Matrix4) => void;
    commit: (delta: THREE.Matrix4) => void;
    cancel: () => void;
  },
) {
  const pose = new THREE.Group();
  const controls = new TransformControls(camera);
  const helper = controls.getHelper();
  scene.add(pose, helper);
  helper.visible = false;
  helper.traverse(object => {
    if (!(object instanceof THREE.Mesh || object instanceof THREE.Line)) return;
    const materials: THREE.Material[] = [object.material].flat();
    for (const material of materials) {
      material.onBeforeCompile = shader => {
        shader.fragmentShader = shader.fragmentShader.replace("#include <clipping_planes_fragment>", "");
      };
    }
  });
  controls.setSize(0.85);
  let mode: ScanTool | null = null;
  let initial = new THREE.Matrix4();
  let pointer: number | null = null;
  let suppressClick = false;

  const delta = () => pose.matrix.clone().multiply(initial.clone().invert());
  const update = () => {
    pose.updateMatrix();
    handlers.change(delta());
  };
  controls.addEventListener("objectChange", update);
  const aim = (event: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    controls.getRaycaster().setFromCamera(new THREE.Vector2(
      (event.clientX - rect.left) / rect.width * 2 - 1,
      1 - (event.clientY - rect.top) / rect.height * 2,
    ), camera);
  };
  const finish = (cancel: boolean) => {
    if (pointer === null) return;
    const id = pointer;
    pointer = null;
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    if (controls.dragging) controls.pointerUp(null);
    canvas.style.cursor = "";
    if (cancel) handlers.cancel();
    else handlers.commit(delta());
  };
  const start = (event: PointerEvent) => {
    if (!mode || pointer !== null || !event.isPrimary || event.button !== 0) return;
    aim(event);
    controls.pointerHover(null);
    if (!controls.axis) return;
    pose.updateMatrix();
    initial.copy(pose.matrix);
    handlers.start();
    controls.pointerDown(null);
    if (!controls.dragging) { handlers.cancel(); return; }
    pointer = event.pointerId;
    suppressClick = true;
    canvas.setPointerCapture(pointer);
    canvas.style.cursor = "grabbing";
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const move = (event: PointerEvent) => {
    if (!mode) return;
    aim(event);
    if (pointer === event.pointerId) {
      controls.pointerMove(null);
      event.stopImmediatePropagation();
    } else if (pointer === null && !event.buttons) {
      controls.pointerHover(null);
      canvas.style.cursor = controls.axis ? "grab" : "";
    }
  };
  const end = (event: PointerEvent) => {
    if (event.pointerId !== pointer) return;
    finish(event.type !== "pointerup");
    event.stopImmediatePropagation();
  };
  const click = (event: MouseEvent) => {
    if (suppressClick) { suppressClick = false; event.stopImmediatePropagation(); }
  };
  const key = (event: KeyboardEvent) => {
    if (event.key === "Escape" && pointer !== null) {
      finish(true);
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };
  const events = new AbortController();
  const options = { capture: true, signal: events.signal };
  canvas.addEventListener("pointerdown", start, options);
  canvas.addEventListener("pointermove", move, options);
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"] as const)
    canvas.addEventListener(name, end, options);
  canvas.addEventListener("click", click, options);
  window.addEventListener("keydown", key, options);
  return {
    show(tool: ScanTool | null, center?: THREE.Vector3) {
      finish(true);
      mode = tool;
      if (tool && center) {
        pose.position.copy(center);
        pose.quaternion.identity();
        pose.updateMatrix();
        controls.setMode(tool === "Move" ? "translate" : "rotate");
        controls.setSpace("world");
        controls.attach(pose);
      } else {
        controls.detach();
      }
      helper.visible = !!tool && !!center;
    },
    dispose() {
      finish(true);
      events.abort();
      controls.removeEventListener("objectChange", update);
      controls.detach();
      helper.dispose();
      helper.removeFromParent();
      pose.removeFromParent();
    },
  };
}
