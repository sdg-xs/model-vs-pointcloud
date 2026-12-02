import assert from "node:assert/strict";
import { readFile, access, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { build } from "esbuild";
import { placementPrecisionPlugin } from "../web/src/model/build-precision-patch.mjs";
import { chromium } from "playwright";
const adapter = "web/src/model/index.ts";
let present = true;
try {
  await access(adapter);
} catch {
  present = false;
}
assert.ok(
  present,
  "model adapter is absent: implement importModel and loadModel",
);
const bundle = (
  await build({
    entryPoints: [adapter],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "es2022",
    plugins: [{name: "observe-camera-pose", setup(build) {
      build.onLoad({filter: /[\\/]model[\\/]index\.ts$/}, async ({path}) => ({
        contents: (await readFile(path, "utf8")).replace("const clock = new THREE.Clock();", "(window as any).testModelCamera = camera; (window as any).testModelScene = scene; const clock = new THREE.Clock();").replace("model.object.applyMatrix4(modelToProject);", "(window as any).testModelOrigin = origin.toArray(); (window as any).testClipPlanes = clipping; (window as any).testModelInitialization?.({ model, core, controls }); model.object.applyMatrix4(modelToProject);"), loader: "ts"
      }));
    }}],
  })
).outputFiles[0].contents;
const worker = (
  await build({
    entryPoints: ["web/src/model/import-worker.ts"],
    plugins: [placementPrecisionPlugin()],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "es2022",
  })
).outputFiles[0].contents;
// Third-party converters such as rvt2frag keep That Open's default origin shift; BIMvsCloud must undo it.
const shiftedWorker = (
  await build({
    entryPoints: ["web/src/model/import-worker.ts"],
    plugins: [placementPrecisionPlugin(), {name: "coordinate-to-origin", setup(build) {
      build.onLoad({filter: /[\\/]model[\\/]import-worker\.ts$/}, async ({path}) => {
        const source = await readFile(path, "utf8");
        assert.equal(source.split("COORDINATE_TO_ORIGIN: false").length, 2, "origin-shift site");
        return {contents: source.replace("COORDINATE_TO_ORIGIN: false", "COORDINATE_TO_ORIGIN: true"), loader: "ts"};
      });
    }}],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "es2022",
  })
).outputFiles[0].contents;
const math = (
  await build({
    stdin: {
      contents: 'export {Vector3,Triangle} from "three";',
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: "esm",
  })
).outputFiles[0].contents;
const stored = new Map<string, Buffer>();
const server = createServer(async (req, res) => {
  try {
    const path = req.url!;
    if (path.startsWith("/api/assets/")) {
      if (req.method === "POST") {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        stored.set(path, Buffer.concat(chunks));
        res.end();
        return;
      }
      if (!stored.has(path)) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.end(stored.get(path));
      return;
    }
    if (path === "/math.js") {
      res.setHeader("content-type", "application/javascript");
      res.end(math);
      return;
    }
    if (path === "/") {
      res.setHeader("content-type", "text/html");
      res.end(
        '<div id="host" style="width:800px;height:600px;margin-left:200px;margin-top:100px"></div>',
      );
      return;
    }
    if (path === "/adapter.js" || path === "/model-import-worker.js" || path === "/shifted-import-worker.js") {
      res.setHeader("content-type", "application/javascript");
      res.end(path === "/adapter.js" ? bundle : path === "/model-import-worker.js" ? worker : shiftedWorker);
      return;
    }
    const files: Record<string, string> = {
      "/fragments-worker.mjs":
        "node_modules/@thatopen/fragments/dist/Worker/worker.mjs",
      "/wasm/web-ifc.wasm": "node_modules/web-ifc/web-ifc.wasm",
      "/fixture.ifc": "tests/fixtures/placed-mm.ifc",
      "/bs17.ifc": "test_files/BS17-IFC.ifc",
    };
    if (path === "/favicon.ico") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (!files[path]) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.setHeader(
      "content-type",
      path.endsWith("wasm")
        ? "application/wasm"
        : path.endsWith("mjs")
          ? "application/javascript"
          : "application/octet-stream",
    );
    res.end(await readFile(files[path]));
  } catch (e) {
    res.writeHead(500);
    res.end(String(e));
  }
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({
  executablePath:
    process.env.CHROME_PATH ||
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
  args: [
    "--use-angle=swiftshader",
    "--enable-webgl",
    "--enable-unsafe-swiftshader",
  ],
});
try {
  const page = await browser.newPage();
  await page.addInitScript(
    () => {
      window.liveWorkers = new Set();
      const RealWorker = window.Worker;
      window.Worker = class extends RealWorker {
        constructor(...args) { super(...args); window.liveWorkers.add(this); }
        terminate() { window.liveWorkers.delete(this); return super.terminate(); }
      };
      (window as any).liveModelObservers = new Set();
      const RealResizeObserver = window.ResizeObserver;
      window.ResizeObserver = class extends RealResizeObserver {
        observe(...args) { (window as any).liveModelObservers.add(this); return super.observe(...args); }
        disconnect() { (window as any).liveModelObservers.delete(this); return super.disconnect(); }
      };
      (window as any).liveModelFrames = new Set();
      const request = window.requestAnimationFrame.bind(window);
      const cancel = window.cancelAnimationFrame.bind(window);
      window.requestAnimationFrame = (callback) => {
        const frame = request((time) => {
          (window as any).liveModelFrames.delete(frame);
          callback(time);
        });
        (window as any).liveModelFrames.add(frame);
        return frame;
      };
      window.cancelAnimationFrame = (frame) => {
        (window as any).liveModelFrames.delete(frame);
        cancel(frame);
      };
    },
  );
  page.on("console", (m) => console.log("browser", m.type(), m.text()));
  page.on("pageerror", (e) => console.error(e));
  await page.goto(`http://127.0.0.1:${(server.address() as any).port}`);
  await page.evaluate("window.__name=(fn)=>fn");
  const expected = JSON.parse(
    await readFile("tests/fixtures/placed-mm.expected.json", "utf8"),
  );
  page.setDefaultTimeout(60000);
  const result = await page.evaluate(async (expected) => {
    const m = await import("/adapter.js");
    const check = (v: any, msg: string) => {
      if (!v) throw Error(msg);
    };
    const source = await (await fetch("/fixture.ifc")).blob();
    const file = new File([source], "proof.ifc");
    const options = {
      projectId: "proof",
      signal: new AbortController().signal,
      onProgress: () => {},
    };
    const a = await m.importModel(file, options);
    const b = await m.importModel(file, options);
    check(
      a.manifest.modelVersionId === b.manifest.modelVersionId,
      "identity changed",
    );
    check(
      a.manifest.artifacts.fragments.sha256 ===
        b.manifest.artifacts.fragments.sha256,
      "Fragments hash changed",
    );
    check(
      a.manifest.artifacts.mesh.sha256 === b.manifest.artifacts.mesh.sha256,
      "mesh hash changed",
    );
    check(a.manifest.sourceUnits.metresPerUnit === 0.001, "mm units");
    let corrupted=false;try{await m.loadModel({...a,files:{...a.files,mesh:new Blob(['tampered'])}},document.getElementById('host'))}catch(e){corrupted=String(e).includes('integrity')}check(corrupted,'tampered artifact was accepted');
    const runtime = await m.loadModel(a, document.getElementById("host"));
    const mesh = runtime.getAnalysisMesh();
    const navigation = await runtime.getNavigation();
    const nodes: any[] = [];
    const visit = (node: any) => { nodes.push(node); node.children.forEach(visit); };
    visit(navigation);
    const container = nodes.find((node) => node.type === "IFCPROJECT");
    check(container?.guid && !container.renderable, "spatial project navigation");
    check(container.name === "Coordinate proof", "spatial project name");
    check((await runtime.getProperties(container.guid)).Name.value === container.name, "container properties");
    let selectedContainer: any;
    const stopContainer = runtime.onSelection((event: any) => selectedContainer = event);
    await runtime.select(container.guid);
    check(selectedContainer?.guid === container.guid, "container selection identity");
    stopContainer();
    for (const action of ["focus", "isolate"]) {
      let rejected = false;
      try { await runtime[action](container.guid); } catch (error) { rejected = String(error).includes("no renderable geometry"); }
      check(rejected, "container " + action + " must reject safely");
    }
    check(expected.every((item: any) => nodes.some((node) => node.guid === item.guid && node.renderable)), "navigation rendered GUID coverage");
    check(mesh.elements.length === expected.length, "required class coverage");
    for (const e of expected) {
      const n = mesh.elements.findIndex((x: any) => x.guid === e.guid);
      check(n >= 0, "missing GUID " + e.guid);
      check(mesh.elements[n].type === e.type, "wrong GUID class");
      const min = [Infinity, Infinity, Infinity],
        max = [-Infinity, -Infinity, -Infinity];
      for (let t = 0; t < mesh.triangleElements.length; t++) {
        if (mesh.triangleElements[t] !== n) continue;
        for (let c = 0; c < 3; c++) {
          const v = mesh.indices[t * 3 + c];
          for (let k = 0; k < 3; k++) {
            min[k] = Math.min(min[k], mesh.positions[v * 3 + k]);
            max[k] = Math.max(max[k], mesh.positions[v * 3 + k]);
          }
        }
      }
      check(
        min.every((v, k) => Math.abs(v - e.min[k]) < 0.001),
        "placed bounds min " + JSON.stringify(min),
      );
      check(
        max.every((v, k) => Math.abs(v - e.max[k]) < 0.001),
        "placed bounds max " + JSON.stringify(max),
      );
    }
    const { Vector3, Triangle } = await import("/math.js");
    const triangle = new Triangle();
    for (const mm of [0, 10, 40]) {
      const angle = (37 * Math.PI) / 180;
      const point = new Vector3(
        1000000 + Math.cos(angle) + (Math.sin(angle) * mm) / 1000,
        2000000 + Math.sin(angle) - (Math.cos(angle) * mm) / 1000,
        31,
      );
      let nearest = Infinity;
      for (let t = 0; t < mesh.triangleElements.length; t++) {
        if (
          mesh.triangleElements[t] !==
          mesh.elements.findIndex((e: any) => e.guid === expected[0].guid)
        )
          continue;
        const v = [0, 1, 2].map((c) =>
          new Vector3().fromArray(mesh.positions, mesh.indices[t * 3 + c] * 3),
        );
        triangle.set(...v);
        nearest = Math.min(
          nearest,
          triangle.closestPointToPoint(point, new Vector3()).distanceTo(point),
        );
      }
      check(Math.abs(nearest - mm / 1000) < 0.001, "known plane " + mm);
      check(nearest > 0.02 === (mm === 40), "20mm tolerance classification");
    }
    await runtime.isolate(expected[0].guid);
    await runtime.focus(expected[0].guid);
    let picked: any;
    const unlisten = runtime.onSelection((s: any) => (picked = s));
    runtime.setScan({positions: new Float64Array([0, 0, 0])});
    runtime.setDisplay({scan: true});
    runtime.selectScan(true);
    const canvas = document.querySelector("canvas")!;
    const rect = canvas.getBoundingClientRect();
    canvas.dispatchEvent(
      new MouseEvent("click", {
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      }),
    );
    await new Promise((r) => setTimeout(r, 600));
    check(
      picked?.guid === expected[0].guid,
      "model picking must work while scan selection is armed: " + JSON.stringify(picked),
    );
    check(
      picked.projectId === "proof" &&
        picked.modelVersionId === a.manifest.modelVersionId,
      "selection identity",
    );
    const hit = new Vector3().fromArray(picked.point);
    (window as any).proofModelHit = hit.toArray();
    const camera = (window as any).testModelCamera;
    const rayDirection = hit.clone().sub(camera.position.clone().add(new Vector3(...(window as any).testModelOrigin))).normalize();
    const scanEvents: any[] = [];
    const stopScan = runtime.onScanTransform(event => scanEvents.push(event));
    const clickCenter = () => canvas.dispatchEvent(new MouseEvent("click", {
      clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
    }));
    runtime.setScan({positions: new Float64Array(hit.clone().addScaledVector(rayDirection, 0.1).toArray())});
    picked = undefined;
    clickCenter();
    await new Promise((r) => setTimeout(r, 600));
    check(picked?.guid === expected[0].guid && !scanEvents.length, "model must win over an occluded scan");
    runtime.setScan({positions: new Float64Array(hit.clone().addScaledVector(rayDirection, -0.1).toArray())});
    clickCenter();
    await new Promise((r) => setTimeout(r, 600));
    check(scanEvents.some(event => event.type === "selected"), "visible scan must win over the model behind it");
    stopScan();
    runtime.selectScan(false);
    runtime.setScan(null);
    let hitDistance = Infinity;
    for (let t = 0; t < mesh.triangleElements.length; t++) {
      if (mesh.elements[mesh.triangleElements[t]].guid !== picked.guid)
        continue;
      const v = [0, 1, 2].map((c) =>
        new Vector3().fromArray(mesh.positions, mesh.indices[t * 3 + c] * 3),
      );
      triangle.set(...v);
      hitDistance = Math.min(
        hitDistance,
        triangle.closestPointToPoint(hit, new Vector3()).distanceTo(hit),
      );
    }
    check(
      hitDistance < 0.001,
      "display/analysis placed geometry disagree " + hitDistance,
    );
    picked = undefined;
    const section = structuredClone(a.manifest.bounds);
    const below = structuredClone(section);
    below.min[2] = 28;
    below.max[2] = 29;
    await runtime.setSectionBox(below);
    canvas.dispatchEvent(
      new MouseEvent("click", {
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      }),
    );
    await new Promise((r) => setTimeout(r, 300));
    check(!picked, "clipped geometry was picked");
    section.min[0] = hit.x + 0.1;
    section.max[0] = Math.max(section.max[0], hit.x + 1);
    await runtime.setSectionBox(section);
    canvas.dispatchEvent(new MouseEvent("click", {
      clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
    }));
    await new Promise((r) => setTimeout(r, 300));
    check(!picked || picked.point[0] >= section.min[0], "picked outside the X section face");
    await runtime.setSectionBox(null);
    await runtime.isolate(expected[1].guid);
    canvas.dispatchEvent(
      new MouseEvent("click", {
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      }),
    );
    await new Promise((r) => setTimeout(r, 300));
    check(picked?.guid !== expected[0].guid, "isolated geometry was picked");
    unlisten();
    const hash = async () => {
      const a = runtime.getAnalysisMesh();
      return m.sha256(
        new Blob([
          a.positions.buffer,
          a.indices.buffer,
          a.triangleElements.buffer,
        ]),
      );
    };
    const before = await hash();
    await runtime.setSectionBox(section);
    await runtime.isolate(expected[0].guid);
    await runtime.preset("top");
    await runtime.setCategoryColors(true);
    check((await hash()) === before, "display modified analysis");
    await runtime.dispose();
    await runtime.dispose();
    check(document.querySelectorAll("canvas").length === 0, "canvas leaked");
    const abort = new AbortController();
    abort.abort();
    let cancelled = false;
    try {
      await m.importModel(file, { ...options, signal: abort.signal });
    } catch (e) {
      cancelled = e.name === "AbortError";
    }
    check(cancelled, "cancellation");
    const during = new AbortController();
    let abortedDuring = false;
    try {
      await m.importModel(file, {
        ...options,
        signal: during.signal,
        onProgress: () => during.abort(),
      });
    } catch (e) {
      abortedDuring = e.name === "AbortError";
    }
    check(abortedDuring, "conversion cancellation");
    const changed = new File(
      [(await file.text()).replace("Proof IfcWall", "Changed IfcWall")],
      "changed.ifc",
    );
    const changedAssets = await m.importModel(changed, options);
    check(
      changedAssets.manifest.modelVersionId !== a.manifest.modelVersionId,
      "changed source reused identity",
    );
    const first = m.importModel(file, options).then(
      () => false,
      (e: any) => e.name === "AbortError",
    );
    const replacement = await m.importModel(file, options);
    check(await first, "replaced import did not abort");
    check(
      replacement.manifest.modelVersionId === a.manifest.modelVersionId,
      "replacement identity",
    );
    const storedAssets: any = {
      kind: "stored",
      manifest: a.manifest,
      artifacts: {},
    };
    for (const key of ["ifc", "fragments", "mesh"]) {
      await fetch("/api/assets/test-" + key, {
        method: "POST",
        body: a.files[key],
      });
      storedAssets.artifacts[key] = {
        artifactId: "test-" + key,
        ...a.manifest.artifacts[key],
      };
    }
    // Stored reopen must never invoke the importer; remove worker route access by replacing Worker only for conversion.
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(url: any, opts: any) {
        if (String(url).includes("import-worker"))
          throw Error("IFC reconversion on reopen");
        super(url, opts);
      }
    };
    const reopened = await m.loadModel(
      storedAssets,
      document.getElementById("host"),
    );
    check(
      reopened.getAnalysisMesh().elements[0].guid === mesh.elements[0].guid,
      "reload GUID",
    );
    await reopened.dispose();
    window.Worker = NativeWorker;
    (window as any).proofAssets = a;
    return a.manifest;
  }, expected);
  console.log(
    "PASS model fixture:",
    result.counts,
    "source",
    result.sourceSha256,
  );
  await page.evaluate(async (guid) => {
    const m = await import("/adapter.js");
    const { Vector3 } = await import("/math.js");
    const runtime = await m.loadModel((window as any).proofAssets, document.getElementById("host"), {pickModelElements: false});
    await runtime.isolate(guid);
    await runtime.focus(guid);
    const canvas = document.querySelector("canvas")!;
    const rect = canvas.getBoundingClientRect();
    const click = () => canvas.dispatchEvent(new MouseEvent("click", {
      clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
    }));
    const modelEvents: any[] = [], scanEvents: any[] = [];
    runtime.onSelection((event: any) => modelEvents.push(event));
    runtime.onScanTransform((event: any) => scanEvents.push(event));
    click();
    await new Promise(resolve => setTimeout(resolve, 600));
    if (modelEvents.length) throw Error("A viewport click selected a model element");
    const point = new Vector3().fromArray((window as any).proofModelHit);
    const camera = (window as any).testModelCamera;
    const origin = new Vector3().fromArray((window as any).testModelOrigin);
    const direction = point.clone().sub(camera.position.clone().add(origin)).normalize();
    runtime.setScan({positions: new Float64Array(point.clone().addScaledVector(direction, 0.1).toArray())});
    runtime.setDisplay({scan: true});
    runtime.selectScan(true);
    click();
    await new Promise(resolve => setTimeout(resolve, 600));
    if (scanEvents.length || modelEvents.length) throw Error("A model must occlude a scan without being selected");
    runtime.setScan({positions: new Float64Array(point.clone().addScaledVector(direction, -0.1).toArray())});
    click();
    await new Promise(resolve => setTimeout(resolve, 600));
    if (!scanEvents.some(event => event.type === "selected") || modelEvents.length)
      throw Error("The visible scan must remain selectable without selecting the model");
    await runtime.dispose();
  }, expected[0].guid);
  console.log("PASS disabled viewport model selection and preserved scan picking");
  const fragments = await page.evaluate(async (expected) => {
    const m = await import("/adapter.js");
    const check = (v: any, msg: string) => {
      if (!v) throw Error(msg);
    };
    const own = (window as any).proofAssets;
    const options = { projectId: "proof", signal: new AbortController().signal, onProgress: () => {} };
    const reread = await m.importModel(new File([own.files.fragments], "proof.frag"), options);
    check(reread.manifest.sourceFormat === "fragments" && !("ifc" in reread.files) && !("ifc" in reread.manifest.artifacts),
      "Fragments source must not carry an IFC artifact");
    check(reread.manifest.sourceSha256 === own.manifest.artifacts.fragments.sha256, "Fragments source identity");
    check(reread.manifest.modelVersionId !== own.manifest.modelVersionId, "Fragments source reused the IFC identity");
    check(reread.manifest.artifacts.mesh.sha256 === own.manifest.artifacts.mesh.sha256,
      "re-importing BIMvsCloud's own .frag changed the analysis mesh");
    const conversion = new Worker("/shifted-import-worker.js", { type: "module" });
    const shifted: Uint8Array = await new Promise((resolve, reject) => {
      conversion.onerror = (e) => reject(Error(e.message));
      conversion.onmessage = ({ data }) => data.error ? reject(Error(data.error)) : data.fragments && resolve(data.fragments);
      fetch("/fixture.ifc").then((r) => r.arrayBuffer()).then((bytes) =>
        conversion.postMessage({ bytes: new Uint8Array(bytes), id: "shifted" }));
    });
    conversion.terminate();
    const assets = await m.importModel(new File([shifted], "shifted.frag"), options);
    const matrix = assets.manifest.modelToProject;
    check(Math.hypot(matrix[12], matrix[13], matrix[14]) > 1e6, "fixture was not origin-shifted " + JSON.stringify(matrix));
    check(assets.manifest.warnings.some((w: string) => w.startsWith("Fragments source:")), "converter provenance warning");
    const mesh = await m.readAnalysisMesh(assets.files.mesh, assets.manifest);
    check(mesh.elements.length === expected.length, "shifted class coverage");
    for (const e of expected) {
      const n = mesh.elements.findIndex((x: any) => x.guid === e.guid);
      check(n >= 0 && mesh.elements[n].type === e.type, "shifted GUID " + e.guid);
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (let t = 0; t < mesh.triangleElements.length; t++) {
        if (mesh.triangleElements[t] !== n) continue;
        for (let c = 0; c < 3; c++)
          for (let k = 0; k < 3; k++) {
            const v = mesh.positions[mesh.indices[t * 3 + c] * 3 + k];
            min[k] = Math.min(min[k], v);
            max[k] = Math.max(max[k], v);
          }
      }
      check(min.every((v, k) => Math.abs(v - e.min[k]) < 0.001) && max.every((v, k) => Math.abs(v - e.max[k]) < 0.001),
        "origin-shifted .frag not restored to project coordinates " + JSON.stringify({ guid: e.guid, min, max }));
    }
    const runtime = await m.loadModel(assets, document.getElementById("host"));
    await runtime.isolate(expected[0].guid);
    await runtime.focus(expected[0].guid);
    let picked: any;
    runtime.onSelection((s: any) => (picked = s));
    const canvas = document.querySelector("#host canvas")!;
    const rect = canvas.getBoundingClientRect();
    canvas.dispatchEvent(new MouseEvent("click", { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 }));
    for (let i = 0; i < 60 && !picked; i++) await new Promise((r) => setTimeout(r, 10));
    check(picked?.guid === expected[0].guid, "shifted .frag viewport click GUID " + JSON.stringify(picked));
    const { Vector3, Triangle } = await import("/math.js");
    const hit = new Vector3().fromArray(picked.point), triangle = new Triangle();
    let distance = Infinity;
    for (let t = 0; t < mesh.triangleElements.length; t++) {
      if (mesh.elements[mesh.triangleElements[t]].guid !== picked.guid) continue;
      triangle.set(...[0, 1, 2].map((c) => new Vector3().fromArray(mesh.positions, mesh.indices[t * 3 + c] * 3)));
      distance = Math.min(distance, triangle.closestPointToPoint(hit, new Vector3()).distanceTo(hit));
    }
    check(distance < 0.001, "shifted .frag display/analysis placement disagree " + distance);
    await runtime.dispose();
    return { counts: assets.manifest.counts, translation: matrix.slice(12, 15) };
  }, expected);
  console.log("PASS Fragments source: own .frag mesh identical; origin-shifted .frag restored", fragments);
  await page.evaluate(async()=>{
    const m=await import('/adapter.js');
    const runtime=await m.loadModel((window as any).proofAssets,document.getElementById('host'));
    const before=runtime.getAnalysisMesh();
    const patch=new Float64Array(9);
    let triangle=0,area=-1;
    for(let i=0;i<before.indices.length;i+=3) {
      const p=[0,1,2].map(j=>before.positions.subarray(before.indices[i+j]*3,before.indices[i+j]*3+3));
      const a=p[1].map((v,k)=>v-p[0][k]),b=p[2].map((v,k)=>v-p[0][k]);
      const size=Math.hypot(a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]);
      if(size>area){area=size;triangle=i;}
    }
    for(let i=0;i<3;i++)patch.set(before.positions.subarray(before.indices[triangle+i]*3,before.indices[triangle+i]*3+3),i*3);
    const element=before.triangleElements[triangle/3];
    runtime.setSurfaceHeatmap({positions:patch,distancesMm:new Float64Array([40]),elementIndices:new Uint32Array([element]),spacingM:.15,sampleCount:3},{min:0,max:80});
    const {Vector3}=await import('/math.js');
    const centre=new Vector3((patch[0]+patch[3]+patch[6])/3,(patch[1]+patch[4]+patch[7])/3,(patch[2]+patch[5]+patch[8])/3);
    // The camera lives in the render frame, which is the project frame minus a whole-metre origin.
    const origin=new Vector3(...(window as any).testModelOrigin as [number,number,number]);
    const projected=centre.clone().sub(origin).project((window as any).testModelCamera);
    const canvas=document.querySelector('#host canvas')!;
    const rect=canvas.getBoundingClientRect();
    const click=()=>canvas.dispatchEvent(new MouseEvent('click',{clientX:rect.left+(projected.x+1)*rect.width/2,clientY:rect.top+(1-projected.y)*rect.height/2}));
    const selections:any[]=[];runtime.onSelection(s=>selections.push(s));
    const box = structuredClone((window as any).proofAssets.manifest.bounds);
    box.min[2] = centre.z - 2;
    box.max[2] = centre.z - 1;
    await runtime.setSectionBox(box);click();await new Promise(r=>setTimeout(r,40));
    if(selections.length)throw Error('Clipped heat map remained pickable');
    await runtime.setSectionBox(null);
    runtime.setDisplay({model:false});click();await new Promise(r=>setTimeout(r,40));
    if(selections.length)throw Error('Hidden heat map remained pickable');
    runtime.setDisplay({model:true});click();
    for(let i=0;i<100&&!selections.length;i++)await new Promise(r=>setTimeout(r,10));
    if(selections[0]?.guid!==before.elements[element].guid)throw Error('Heat map picking lost GUID identity');
    await runtime.isolate(before.elements[element].guid);
    await runtime.isolate(null);
    const after=runtime.getAnalysisMesh();
    if(before.positions.some((v,i)=>v!==after.positions[i]))throw Error('Heat map changed analysis positions');
    runtime.setSurfaceHeatmap(null,{min:0,max:80});
    await runtime.dispose();
  });
  console.log('PASS surface heatmap GUID picking, clipping/layer visibility and canonical geometry invariance');
  await page.evaluate(async () => {
    const m = await import("/adapter.js");
    const r = await m.loadModel(
      (window as any).proofAssets,
      document.getElementById("host"),
    );
    (window as any).overlayRuntime = r;
    r.setScan({positions: new Float32Array([-1, 0, 0, 1, 0, 0])});
    r.setDisplay({model: false, scan: true, results: false});
    await r.fit();
    const {Vector3} = await import("/math.js");
    const eye = (window as any).testModelCamera.position.clone().add(new Vector3(...(window as any).testModelOrigin as [number, number, number]));
    if (eye.length() > 10)
      throw Error("Scan-only Fit used the distant IFC frame instead of the visible scan");
    r.setScan(null);
    await r.preset("top");
    r.setDisplay({ model: false, scan: false, results: false, pointSize: 1 });
  });
  await page.waitForTimeout(200);
  const empty = await page.screenshot();
  await page.evaluate(async () => {
    const box = structuredClone((window as any).proofAssets.manifest.bounds);
    box.max[2] = 32;
    await (window as any).overlayRuntime.setSectionBox(box);
  });
  await page.waitForTimeout(200);
  const boxOnly = await page.screenshot();
  assert.notDeepEqual(boxOnly, empty, "active section box must have a visible outline");
  await page.evaluate(() => {
    const r = (window as any).overlayRuntime;
    r.setScan({ positions: new Float64Array([1000010, 2000006, 33]) });
    r.setResults({ positions: new Float64Array([1000010, 2000006, 33]) });
  });
  await page.waitForTimeout(200);
  assert.deepEqual(
    await page.screenshot(),
    boxOnly,
    "new overlays must honor cached hidden display",
  );
  await page.evaluate(async () => {
    (window as any).overlayRuntime.setDisplay({ scan: true, results: true });
  });
  await page.waitForTimeout(200);
  assert.deepEqual(
    await page.screenshot(),
    boxOnly,
    "new overlays must honor active clipping",
  );
  await page.evaluate(() => (window as any).overlayRuntime.setSectionBox(null));
  await page.waitForTimeout(200);
  assert.notDeepEqual(
    await page.screenshot(),
    empty,
    "visible un-clipped overlays must render",
  );
  await page.evaluate(() => (window as any).overlayRuntime.dispose());
  assert.equal(
    await page.evaluate(() => window.liveWorkers.size),
    0,
    "fragment/conversion workers leaked",
  );
  console.log("PASS overlay visibility, clip inheritance and worker disposal");
  await page.evaluate(async () => {
    const m = await import("/adapter.js");
    const r = await m.loadModel((window as any).proofAssets, document.getElementById("host"));
    (window as any).focusRuntime = r;
    await r.preset("isometric");
    const camera = (window as any).testModelCamera;
    const before = camera.quaternion.clone();
    await r.focus("0000000000000000000002");
    if (before.angleTo(camera.quaternion) > 1e-6) throw Error("focus snapped planar selection away from chosen camera angle");
  });
  const paintedPixels = async (target: "geometry" | "red splat" = "geometry") => {
    const png = await page.locator("canvas").screenshot();
    return page.evaluate(async ({base64, target}) => {
      const img = new Image(); img.src = "data:image/png;base64," + base64; await img.decode();
      const canvas = document.createElement("canvas"); canvas.width = img.width; canvas.height = img.height;
      const ctx = canvas.getContext("2d")!; ctx.drawImage(img, 0, 0);
      const pixels = ctx.getImageData(0, 0, img.width, img.height).data;
      let different = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const contrast = target === "red splat" ? pixels[i] - pixels[i+2] :
          Math.abs(pixels[i]-pixels[0])+Math.abs(pixels[i+1]-pixels[1])+Math.abs(pixels[i+2]-pixels[2]);
        if (contrast > 15) different++;
      }
      return different;
    }, {base64: png.toString("base64"), target});
  };
  await page.waitForTimeout(200);
  assert.ok(await paintedPixels() > 1000, "focused model must be visible");
  await page.evaluate(() => {
    const nativeFrame = window.requestAnimationFrame.bind(window);
    (window as any).nativeFrame = nativeFrame;
    window.requestAnimationFrame = cb => nativeFrame(t => { setTimeout(() => cb(t), 2000); });
  });
  await page.waitForTimeout(100);
  await page.evaluate(() => { const host = document.getElementById("host")!; host.style.width = "390px"; host.style.height = "360px"; host.style.margin = "0"; });
  assert.ok(await paintedPixels() > 1000, "resized viewport must paint without waiting for next animation frame");
  await page.evaluate(async () => { window.requestAnimationFrame = (window as any).nativeFrame; await (window as any).focusRuntime.dispose(); });
  console.log("PASS angle-preserving focus and painted resized viewport");
  const failedInitializations = await page.evaluate(async () => {
    const m = await import("/adapter.js");
    const stages = [
      ["getItemsIdsWithGeometry", 1],
      ["getGuidsByLocalIds", 1],
      ["getLocalIds", 1],
      ["getGuidsByLocalIds", 2],
      ["setLookAt", 1],
    ] as const;
    const outcomes = [];
    for (const [method, failureCall] of stages) {
      const workersBefore = window.liveWorkers.size;
      const canvasesBefore = document.querySelectorAll("canvas").length;
      const observersBefore = (window as any).liveModelObservers.size;
      const framesBefore = (window as any).liveModelFrames.size;
      const failure = new Error(`injected initialization failure: ${method}/${failureCall}`);
      (window as any).testModelInitialization = ({ model, controls }) => {
        const target = method === "setLookAt" ? controls : model;
        const original = target[method].bind(target);
        let calls = 0;
        target[method] = async (...args) => {
          if (++calls === failureCall) throw failure;
          return original(...args);
        };
      };
      let originalFailure = false;
      try {
        const runtime = await m.loadModel((window as any).proofAssets, document.getElementById("host"));
        await runtime.dispose();
      } catch (error) {
        originalFailure = error === failure;
      } finally {
        delete (window as any).testModelInitialization;
      }
      outcomes.push({
        stage: `${method}/${failureCall}`,
        originalFailure,
        workers: window.liveWorkers.size - workersBefore,
        canvases: document.querySelectorAll("canvas").length - canvasesBefore,
        observers: (window as any).liveModelObservers.size - observersBefore,
        frames: (window as any).liveModelFrames.size - framesBefore,
      });
    }
    return outcomes;
  });
  for (const outcome of failedInitializations) {
    assert.equal(outcome.originalFailure, true, `${outcome.stage}: preserve initialization error`);
    assert.equal(outcome.workers, 0, `${outcome.stage}: failed initialization leaked workers`);
    assert.equal(outcome.canvases, 0, `${outcome.stage}: failed initialization leaked canvas`);
    assert.equal(outcome.observers, 0, `${outcome.stage}: failed initialization leaked resize observer`);
    assert.equal(outcome.frames, 0, `${outcome.stage}: failed initialization leaked animation frame`);
  }
  console.log("PASS failed model initialization releases workers and canvas for all post-load queries and initial fit");
  await page.evaluate(async () => {
    const m = await import("/adapter.js");
    const r = await m.loadModel((window as any).proofAssets, document.getElementById("host"));
    (window as any).sectionRuntime = r;
    r.setDisplay({ model: false, results: false, scan: false, splat: true });
    await r.preset("top");
    r.setAlignment([1,0,0,0, 0,1,0,0, 0,0,1,0, 1000010,2000006,33,1]);
    await r.setSectionBox({min:[1000000,1999996,23], max:[1000020,2000016,43]});
    const names = "x y z f_dc_0 f_dc_1 f_dc_2 opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3".split(" ");
    const header = ["ply","format binary_little_endian 1.0","element vertex 1",
      ...names.map(n=>`property float ${n}`),"end_header",""].join("\n");
    const file = new File([header, new Float32Array([0,0,0, 1,0,0, 7,-1,-1,-1, 1,0,0,0])], "section.ply");
    const loaded = await r.setSplat(file);
    if (loaded?.count !== 1) throw Error("Section fixture splat failed to load");
  });
  for (let i=0; i<30 && !(await paintedPixels("red splat")); i++) await page.waitForTimeout(100);
  assert.ok(await paintedPixels("red splat") > 5, "aligned splat inside section must render");
  for (const axis of [0,1,2]) {
    for (const side of ["min","max"] as const) {
      await page.evaluate(async ({axis,side}) => {
        const c = [1000010,2000006,33];
        const box = {min:c.map(n=>n-10), max:c.map(n=>n+10)};
        box[side][axis] = c[axis]+(side==="min" ? 5 : -5);
        await (window as any).sectionRuntime.setSectionBox(box);
      }, {axis,side});
      assert.equal(await paintedPixels("red splat"), 0, `splat escaped section ${side} face ${axis}`);
    }
  }
  await page.evaluate(()=>(window as any).sectionRuntime.setSectionBox(null));
  assert.ok(await paintedPixels("red splat") > 5, "disabling section must restore the splat");
  await page.evaluate(async () => {
    const r = (window as any).sectionRuntime;
    await r.setSectionBox({min:[1000005,2000001,28], max:[1000015,2000011,38]});
    await r.setSectionTool("Resize");
  });
  const sectionState = () => page.evaluate(() => {
    const planes = (window as any).testClipPlanes;
    const camera = (window as any).testModelCamera;
    const center = camera.position.clone().set(0,0,0);
    const widths = [];
    for (let i=0; i<6; i+=2) {
      center.addScaledVector(planes[i].normal,(planes[i+1].constant-planes[i].constant)/2);
      widths.push(planes[i].constant+planes[i+1].constant);
    }
    const rect = document.querySelector("canvas")!.getBoundingClientRect();
    const screen = (p: typeof center) => {
      p.project(camera);
      return {x:rect.left+(p.x+1)*rect.width/2,y:rect.top+(1-p.y)*rect.height/2};
    };
    return {center:center.toArray(), at:screen(center.clone()),
      grip:screen(center.clone().addScaledVector(planes[0].normal,widths[0]/2)), widths,
      constants:planes.map(p=>p.constant), normals:planes.map(p=>p.normal.toArray()),
      camera:[...camera.position.toArray(),...camera.quaternion.toArray()]};
  });
  const drag = async (start: {x:number;y:number}, dx: number, dy: number) => {
    await page.mouse.move(start.x,start.y);
    assert.equal(await page.locator("canvas").evaluate(el=>el.style.cursor), "grab");
    await page.mouse.down();
    await page.mouse.move(start.x+dx,start.y+dy,{steps:5});
    await page.mouse.up();
  };
  const initial = await sectionState();
  await drag(initial.grip,18,0);
  const resized = await sectionState();
  assert.ok(Math.abs(resized.widths[0]-initial.widths[0])>0.1, "grip must resize the picked face");
  assert.equal(resized.constants[0],initial.constants[0], "opposite face must stay fixed");
  assert.deepEqual(resized.widths.slice(1),initial.widths.slice(1));
  await page.evaluate(()=>(window as any).sectionRuntime.setSectionTool("Move"));
  await drag(resized.at,12,-8);
  const moved = await sectionState();
  assert.ok(Math.hypot(...moved.center.map((v,i)=>v-resized.center[i]))>0.1, "dragging the box must translate it");
  assert.deepEqual(moved.normals,resized.normals);
  assert.ok(moved.widths.every((v,i)=>Math.abs(v-resized.widths[i])<1e-8));
  await page.evaluate(()=>(window as any).sectionRuntime.setSectionTool("Rotate"));
  // Locate the outer ring from outside, not an assumed gizmo size in world metres.
  let ringX = moved.at.x + 95;
  for (;ringX>moved.at.x+8;ringX-=2) {
    await page.mouse.move(ringX,moved.at.y);
    if (await page.locator("canvas").evaluate(el=>el.style.cursor==="grab")) break;
  }
  const radius = ringX-moved.at.x;
  const ringPoint = (degrees:number) => {
    const angle = degrees*Math.PI/180;
    return {x:moved.at.x+radius*Math.cos(angle), y:moved.at.y+radius*Math.sin(angle)};
  };
  const rotationAngle = (before: typeof moved, after: typeof moved) => {
    const trace = [0,2,4].reduce((sum,i)=>sum+after.normals[i].reduce((dot,v,j)=>dot+v*before.normals[i][j],0),0);
    return Math.acos(Math.max(-1,Math.min(1,(trace-1)/2)))*180/Math.PI;
  };
  const twenty = ringPoint(20);
  await drag(ringPoint(0),twenty.x-ringX,twenty.y-moved.at.y);
  const freeRotation = await sectionState();
  assert.ok(rotationAngle(moved,freeRotation)>10 && rotationAngle(moved,freeRotation)<30,
    "rotation must move smoothly between snap points");
  const almostNinety = ringPoint(87);
  await drag(twenty,almostNinety.x-twenty.x,almostNinety.y-twenty.y);
  const rotated = await sectionState();
  assert.ok(rotated.normals.some((n,i)=>n.some((v,j)=>Math.abs(v-moved.normals[i][j])>0.05)),
    "rotating the gizmo must rotate actual clipping planes");
  assert.ok(Math.abs(rotationAngle(moved,rotated)-90)<1e-4, "rotation must snap near 90 degrees across drags");
  assert.ok(rotated.center.every((v,i)=>Math.abs(v-moved.center[i])<1e-8));
  assert.ok(rotated.widths.every((v,i)=>Math.abs(v-moved.widths[i])<1e-8));
  assert.deepEqual(rotated.camera,initial.camera,"editing the section must not orbit the camera");
  const pastNinety = ringPoint(107);
  await drag(almostNinety,pastNinety.x-almostNinety.x,pastNinety.y-almostNinety.y);
  const beyondSnap = await sectionState();
  assert.ok(rotationAngle(rotated,beyondSnap)>10 && rotationAngle(rotated,beyondSnap)<30,
    "rotation must continue freely after leaving a snap point");
  await drag(pastNinety,almostNinety.x-pastNinety.x,almostNinety.y-pastNinety.y);
  const snappedBack = await sectionState();
  assert.ok(rotationAngle(rotated,snappedBack)<1e-4, "rotation must snap back to 90 degrees");
  const almostHalfTurn = ringPoint(174);
  await drag(almostNinety,almostHalfTurn.x-almostNinety.x,almostHalfTurn.y-almostNinety.y);
  const halfTurn = await sectionState();
  assert.ok(Math.abs(rotationAngle(moved,halfTurn)-180)<1e-4, "rotation must also snap near 180 degrees");
  await drag(almostHalfTurn,almostNinety.x-almostHalfTurn.x,almostNinety.y-almostHalfTurn.y);
  const afterTurns = await sectionState();
  assert.ok(rotationAngle(rotated,afterTurns)<1e-4, "rotation must return to the 90-degree snap");
  await page.evaluate(async () => {
    const r = (window as any).sectionRuntime;
    await r.setSectionTool(null);
    if ((window as any).testClipPlanes.length) throw Error("Section planes survived deactivation");
    await r.setSectionTool("Resize");
  });
  assert.deepEqual((await sectionState()).constants,afterTurns.constants);
  await drag(afterTurns.grip,12,4);
  const localResize = await sectionState();
  assert.deepEqual(localResize.normals,afterTurns.normals);
  assert.ok(Math.abs(localResize.widths[0]-afterTurns.widths[0])>0.05);
  assert.ok(Math.abs(localResize.constants[0]-afterTurns.constants[0])<1e-8);
  await page.evaluate(()=>(window as any).sectionRuntime.dispose());
  console.log("PASS six-face splat clipping, face grips, direct box translation and rotation-gizmo drags");
  await page.evaluate(async () => {
    const m = await import("/adapter.js");
    const r = await m.loadModel((window as any).proofAssets, document.getElementById("host"));
    (window as any).scanRuntime = r;
    (window as any).scanEvents = [];
    r.onScanTransform(event => {
      (window as any).scanEvents.push(event);
      if (event.type === "selected") {
        r.setScanTool("Move");
        void r.setSectionTool("Move", false);
      }
    });
    r.setAlignment([1,0,0,0, 0,1,0,0, 0,0,1,0, 1000010,2000006,33,1]);
    r.setScan({positions:new Float64Array([0,0,0])});
    r.setDisplay({ model:false, scan:false, splat:true, results:false });
    const names = "x y z f_dc_0 f_dc_1 f_dc_2 opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3".split(" ");
    const header = ["ply","format binary_little_endian 1.0","element vertex 1",
      ...names.map(n=>`property float ${n}`),"end_header",""].join("\n");
    await r.setSplat(new File([header,new Float32Array([0,0,0,1,0,0,7,-1,-1,-1,1,0,0,0])],"scan.ply"));
    await r.preset("top");
    await r.setSectionBox({min:[1000000,1999996,23], max:[1000020,2000016,43]});
    await r.setSectionTool("Move");
    r.selectScan(true);
  });
  const scanClipBefore = await page.evaluate(() => (window as any).testClipPlanes.map((p:any) => ({
    normal: p.normal.toArray(), constant: p.constant,
  })));
  const scanScreen = await page.evaluate(() => {
    const camera = (window as any).testModelCamera;
    const p = camera.position.clone().set(1000010,2000006,33);
    p.sub(camera.position.clone().fromArray((window as any).testModelOrigin)).project(camera);
    const rect = document.querySelector("canvas")!.getBoundingClientRect();
    return {x:rect.left+(p.x+1)*rect.width/2,y:rect.top+(1-p.y)*rect.height/2};
  });
  await page.mouse.click(scanScreen.x,scanScreen.y);
  await page.waitForFunction(() => (window as any).scanEvents.some(e => e.type === "selected"));
  const selectedAppearance = await page.evaluate(() => {
    const scene = (window as any).testModelScene;
    return {
      tint: scene.children.find((child:any) => child.recolor?.isColor).recolor.toArray(),
      preview: scene.children.find((child:any) => child.isPoints).material.color.toArray(),
      camera: (window as any).testModelCamera.position.toArray(),
    };
  });
  await page.evaluate(() => (window as any).scanRuntime.setScanTool(null));
  await page.waitForTimeout(100);
  const selectedPixels = await page.locator("canvas").screenshot();
  await page.evaluate(() => (window as any).scanRuntime.selectScan(true));
  await page.waitForTimeout(100);
  const unselectedPixels = await page.locator("canvas").screenshot();
  const unselectedAppearance = await page.evaluate(() => {
    const scene = (window as any).testModelScene;
    return {
      tint: scene.children.find((child:any) => child.recolor?.isColor).recolor.toArray(),
      preview: scene.children.find((child:any) => child.isPoints).material.color.toArray(),
    };
  });
  assert.notDeepEqual(selectedAppearance.tint, unselectedAppearance.tint, "selected splats must be highlighted");
  assert.notDeepEqual(selectedAppearance.preview, unselectedAppearance.preview, "selected point preview must be highlighted");
  assert.notDeepEqual(selectedPixels, unselectedPixels, "scan highlighting must change the rendered splat");
  await page.evaluate(() => (window as any).scanRuntime.selectScanFromList());
  assert.equal(await page.evaluate(() => (window as any).scanEvents.filter(e => e.type === "selected").length), 2);
  assert.deepEqual(await page.evaluate(() => (window as any).testModelCamera.position.toArray()), selectedAppearance.camera,
    "list selection must preserve the camera");
  assert.deepEqual(await page.evaluate(() => (window as any).testClipPlanes.map((p:any) => ({
    normal: p.normal.toArray(), constant: p.constant,
  }))), scanClipBefore, "list selection must preserve section clipping planes");
  const findScanHandle = async (center:{x:number;y:number}) => {
    for (let radius=8; radius<100; radius+=2) {
      for (const [dx,dy] of [[radius,0],[-radius,0],[0,radius],[0,-radius]]) {
        await page.mouse.move(center.x+dx,center.y+dy);
        if (await page.locator("canvas").evaluate(el=>el.style.cursor==="grab"))
          return {x:center.x+dx,y:center.y+dy};
      }
    }
    throw Error("Scan transform handle not found");
  };
  await drag(await findScanHandle(scanScreen),24,15);
  const moveEvents = await page.evaluate(() => (window as any).scanEvents);
  const movedScan = moveEvents.findLast((event:any) => event.type === "commit");
  assert.ok(movedScan && movedScan.matrix.slice(12,15).some((n:number,i:number) =>
    Math.abs(n-[1000010,2000006,33][i]) > 0.01), "scan drag must change project translation");
  assert.deepEqual(await page.evaluate(() => (window as any).testClipPlanes.map((p:any) => ({
    normal: p.normal.toArray(), constant: p.constant,
  }))), scanClipBefore, "scan placement must preserve section clipping planes");
  await page.evaluate(matrix => {
    const r = (window as any).scanRuntime;
    r.setAlignment(matrix);
    r.setScanTool("Rotate");
  }, movedScan.matrix);
  const movedScreen = await page.evaluate((matrix) => {
    const camera = (window as any).testModelCamera;
    const p = camera.position.clone().fromArray(matrix.slice(12,15));
    p.sub(camera.position.clone().fromArray((window as any).testModelOrigin)).project(camera);
    const rect = document.querySelector("canvas")!.getBoundingClientRect();
    return {x:rect.left+(p.x+1)*rect.width/2,y:rect.top+(1-p.y)*rect.height/2};
  }, movedScan.matrix);
  await drag(await findScanHandle(movedScreen),-12,25);
  const scanEvents = await page.evaluate(() => (window as any).scanEvents);
  const rotatedScan = scanEvents.findLast((event:any) => event.type === "commit");
  assert.ok(rotatedScan.matrix.slice(0,12).some((n:number,i:number) =>
    Math.abs(n-movedScan.matrix[i])>0.01), "scan ring must rotate the rigid transform");
  assert.deepEqual(await page.evaluate(() => (window as any).testClipPlanes.map((p:any) => ({
    normal: p.normal.toArray(), constant: p.constant,
  }))), scanClipBefore, "scan rotation must preserve section clipping planes");
  await page.evaluate(matrix => (window as any).scanRuntime.setAlignment(matrix), rotatedScan.matrix);
  const placement = () => page.evaluate(() =>
    (window as any).testModelScene.children.find((child:any) => child.isPoints).matrix.toArray());
  const beforeCancel = await placement();
  const handle = await findScanHandle(movedScreen);
  await page.mouse.move(handle.x,handle.y);
  await page.mouse.down();
  await page.mouse.move(handle.x-14,handle.y+20,{steps:5});
  assert.notDeepEqual(await placement(), beforeCancel, "drag must preview scan placement");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.deepEqual(await placement(), beforeCancel, "escape must restore the saved scan placement");
  assert.equal((await page.evaluate(() => (window as any).scanEvents)).at(-1).type, "cancel");
  await page.evaluate(() => (window as any).scanRuntime.dispose());
  console.log("PASS visible scan selection and origin-shifted move/rotate gizmos");
  await page.evaluate(async () => {
    const m = await import("/adapter.js");
    const r = await m.loadModel((window as any).proofAssets, document.getElementById("host"));
    (window as any).precisionRuntime = r;
    r.setDisplay({ model: false, scan: false, results: false, splat: true });
    r.setAlignment([1,0,0,0, 0,1,0,0, 0,0,1,0, 1000010,2000006,33,1]);
    const names = "x y z f_dc_0 f_dc_1 f_dc_2 opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3".split(" ");
    const count = 201;
    const header = ["ply","format binary_little_endian 1.0",`element vertex ${count}`,
      ...names.map(n=>`property float ${n}`),"end_header",""].join("\n");
    const data = new Float32Array(count * names.length);
    for (let i = 0; i < count; i++) {
      const offset = i * names.length;
      data.set([0, i / 100, 0, 1, 0, 0, 7, Math.log(0.0067), Math.log(0.0067), Math.log(0.0067), 1, 0, 0, 0], offset);
    }
    const loaded = await r.setSplat(new File([header, data], "precision.ply"));
    if (loaded?.count !== count) throw Error(`Precision fixture loaded ${loaded?.count} splats, expected ${count}`);
    await r.fit();
  });
  await page.waitForTimeout(300);
  const precisionPng = await page.locator("canvas").screenshot();
  const precisionCoverage = await page.evaluate(async (base64) => {
    const img = new Image(); img.src = "data:image/png;base64," + base64; await img.decode();
    const canvas = document.createElement("canvas"); canvas.width = img.width; canvas.height = img.height;
    const ctx = canvas.getContext("2d")!; ctx.drawImage(img, 0, 0);
    const pixels = ctx.getImageData(0, 0, img.width, img.height).data;
    const background = Array.from(pixels.slice(0, 3));
    const points: [number, number][] = [];
    for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      if (Math.abs(pixels[i]-background[0])+Math.abs(pixels[i+1]-background[1])+Math.abs(pixels[i+2]-background[2]) > 15)
        points.push([x, y]);
    }
    if (points.length < 20) return { painted: points.length, longestGap: Infinity };
    const meanX = points.reduce((s,p)=>s+p[0],0)/points.length;
    const meanY = points.reduce((s,p)=>s+p[1],0)/points.length;
    let xx=0, xy=0, yy=0;
    for (const [x,y] of points) { const dx=x-meanX, dy=y-meanY; xx+=dx*dx; xy+=dx*dy; yy+=dy*dy; }
    const angle = 0.5 * Math.atan2(2*xy, xx-yy);
    const bins = new Set(points.map(([x,y])=>Math.round((x-meanX)*Math.cos(angle)+(y-meanY)*Math.sin(angle))));
    const sorted = [...bins].sort((a,b)=>a-b);
    let longestGap = 0, gap = 0;
    for (let i=sorted[0]; i<=sorted[sorted.length-1]; i++) {
      if (bins.has(i)) gap=0; else longestGap=Math.max(longestGap,++gap);
    }
    return { painted: points.length, longestGap };
  }, precisionPng.toString("base64"));
  assert.ok(precisionCoverage.painted > 20, "high-coordinate splats must paint visible pixels");
  assert.ok(precisionCoverage.longestGap <= 3, `1 cm-spaced splats should not form bands; longest pixel gap was ${precisionCoverage.longestGap}`);
  await page.evaluate(()=>(window as any).precisionRuntime.dispose());
  console.log("PASS high-coordinate Gaussian splats render without precision banding");
  if (process.env.MODEL_BS17 === "1" || process.env.MODEL_WORKSHOP === "1") {
    const proof = await page.evaluate(async () => {
      const m = await import("/adapter.js");
      const start = performance.now();
      const response = await fetch("/bs17.ifc");
      if (!response.ok) throw Error(`Missing BS17 IFC fixture: HTTP ${response.status}`);
      const a = await m.importModel(new File([await response.blob()], "BS17-IFC.ifc"), {
        projectId: "bs17",
        signal: new AbortController().signal,
        onProgress: () => {},
      });
      const mesh = await m.readAnalysisMesh(a.files.mesh, a.manifest);
      const counts = new Uint32Array(mesh.elements.length);
      for (const i of mesh.triangleElements) counts[i]++;
      const triangleCounts = Object.fromEntries(mesh.elements.map((e: { guid: string }, i: number) => [e.guid, counts[i]]));
      await fetch("/api/assets/bs17-mesh", {
        method: "POST",
        body: a.files.mesh,
      });
      return {
        seconds: (performance.now() - start) / 1000,
        manifest: a.manifest,
        triangleCounts,
      };
    });
    await mkdir(".hemyrso/verification-thatopen", { recursive: true });
    await writeFile(
      ".hemyrso/verification-thatopen/bs17-proof.json",
      JSON.stringify(proof, null, 2),
    );
    await writeFile(
      ".hemyrso/verification-thatopen/bs17-mesh.bin",
      stored.get("/api/assets/bs17-mesh")!,
    );
    assert.equal(proof.manifest.counts.classes.IFCOPENINGELEMENT, undefined, "opening voids must not be model surfaces");
    assert.ok(proof.manifest.counts.classes.IFCWALL > 0, "physical walls remain");
    console.log(
      "PASS BS17",
      proof.seconds + "s",
      proof.manifest.counts,
      "warnings",
      proof.manifest.warnings,
      "bytes",
      proof.manifest.artifacts,
    );
  }
} finally {
  await browser.close();
  await new Promise<void>((r) => server.close(() => r()));
}
