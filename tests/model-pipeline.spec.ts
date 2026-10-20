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
        contents: (await readFile(path, "utf8")).replace("const clock = new THREE.Clock();", "(window as any).testModelCamera = camera; const clock = new THREE.Clock();").replace("model.object.applyMatrix4(projectMatrix);", "(window as any).testModelInitialization?.({ model, core, controls }); model.object.applyMatrix4(projectMatrix);"), loader: "ts"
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
    if (path === "/adapter.js" || path === "/model-import-worker.js") {
      res.setHeader("content-type", "application/javascript");
      res.end(path === "/adapter.js" ? bundle : worker);
      return;
    }
    const files: Record<string, string> = {
      "/fragments-worker.mjs":
        "node_modules/@thatopen/fragments/dist/Worker/worker.mjs",
      "/wasm/web-ifc.wasm": "node_modules/web-ifc/web-ifc.wasm",
      "/fixture.ifc": "tests/fixtures/placed-mm.ifc",
      "/workshop.ifc": "workshop-scan-bim-viewer/workshop.ifc",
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
      "viewport click GUID " + JSON.stringify(picked),
    );
    check(
      picked.projectId === "proof" &&
        picked.modelVersionId === a.manifest.modelVersionId,
      "selection identity",
    );
    const hit = new Vector3().fromArray(picked.point);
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
    await runtime.setClip(29);
    canvas.dispatchEvent(
      new MouseEvent("click", {
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      }),
    );
    await new Promise((r) => setTimeout(r, 300));
    check(!picked, "clipped geometry was picked");
    await runtime.setClip(null);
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
    await runtime.setClip(31);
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
    runtime.setSurfaceHeatmap({positions:patch,distancesMm:new Float64Array([40]),elementIndices:new Uint32Array([element]),spacingM:.15,sampleCount:3},20);
    await runtime.setClip(null);
    const {Vector3}=await import('/math.js');
    const centre=new Vector3((patch[0]+patch[3]+patch[6])/3,(patch[1]+patch[4]+patch[7])/3,(patch[2]+patch[5]+patch[8])/3);
    const projected=centre.clone().project((window as any).testModelCamera);
    const canvas=document.querySelector('#host canvas')!;
    const rect=canvas.getBoundingClientRect();
    const click=()=>canvas.dispatchEvent(new MouseEvent('click',{clientX:rect.left+(projected.x+1)*rect.width/2,clientY:rect.top+(1-projected.y)*rect.height/2}));
    const selections:any[]=[];runtime.onSelection(s=>selections.push(s));
    await runtime.setClip(centre.z-1);click();await new Promise(r=>setTimeout(r,40));
    if(selections.length)throw Error('Clipped heat map remained pickable');
    await runtime.setClip(null);
    runtime.setDisplay({model:false});click();await new Promise(r=>setTimeout(r,40));
    if(selections.length)throw Error('Hidden heat map remained pickable');
    runtime.setDisplay({model:true});click();
    for(let i=0;i<100&&!selections.length;i++)await new Promise(r=>setTimeout(r,10));
    if(selections[0]?.guid!==before.elements[element].guid)throw Error('Heat map picking lost GUID identity');
    await runtime.isolate(before.elements[element].guid);
    await runtime.isolate(null);
    const after=runtime.getAnalysisMesh();
    if(before.positions.some((v,i)=>v!==after.positions[i]))throw Error('Heat map changed analysis positions');
    runtime.setSurfaceHeatmap(null,20);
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
    await r.preset("top");
    r.setDisplay({ model: false, scan: false, results: false, pointSize: 1 });
    await r.setClip(34);
  });
  await page.waitForTimeout(200);
  const empty = await page.screenshot();
  await page.evaluate(() => {
    const r = (window as any).overlayRuntime;
    r.setScan({ positions: new Float64Array([1000010, 2000006, 33]) });
    r.setResults({ positions: new Float64Array([1000010, 2000006, 33]) });
  });
  await page.waitForTimeout(200);
  assert.deepEqual(
    await page.screenshot(),
    empty,
    "new overlays must honor cached hidden display",
  );
  await page.evaluate(async () => {
    await (window as any).overlayRuntime.setClip(32);
    (window as any).overlayRuntime.setDisplay({ scan: true, results: true });
  });
  await page.waitForTimeout(200);
  assert.deepEqual(
    await page.screenshot(),
    empty,
    "new overlays must honor active clipping",
  );
  await page.evaluate(() => (window as any).overlayRuntime.setClip(null));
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
  const paintedPixels = async () => {
    const png = await page.locator("canvas").screenshot();
    return page.evaluate(async (base64) => {
      const img = new Image(); img.src = "data:image/png;base64," + base64; await img.decode();
      const canvas = document.createElement("canvas"); canvas.width = img.width; canvas.height = img.height;
      const ctx = canvas.getContext("2d")!; ctx.drawImage(img, 0, 0);
      const pixels = ctx.getImageData(0, 0, img.width, img.height).data;
      let different = 0;
      for (let i = 0; i < pixels.length; i += 4) if (Math.abs(pixels[i]-pixels[0])+Math.abs(pixels[i+1]-pixels[1])+Math.abs(pixels[i+2]-pixels[2]) > 15) different++;
      return different;
    }, png.toString("base64"));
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
  if (process.env.MODEL_WORKSHOP === "1") {
    const proof = await page.evaluate(async () => {
      const m = await import("/adapter.js");
      const start = performance.now();
      const b = await (await fetch("/workshop.ifc")).blob();
      const a = await m.importModel(new File([b], "workshop.ifc"), {
        projectId: "workshop",
        signal: new AbortController().signal,
        onProgress: () => {},
      });
      const mesh = await m.readAnalysisMesh(a.files.mesh, a.manifest);
      const triangleCounts = Object.fromEntries(
        mesh.elements.map((e: any, i: number) => [
          e.guid,
          mesh.triangleElements.reduce(
            (n: number, v: number) => n + (v === i ? 1 : 0),
            0,
          ),
        ]),
      );
      await fetch("/api/assets/workshop-mesh", {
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
      ".hemyrso/verification-thatopen/workshop-proof.json",
      JSON.stringify(proof, null, 2),
    );
    await writeFile(
      ".hemyrso/verification-thatopen/workshop-mesh.bin",
      stored.get("/api/assets/workshop-mesh")!,
    );
    console.log(
      "PASS workshop",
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
