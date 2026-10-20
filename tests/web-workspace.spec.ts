import assert from "node:assert/strict";
import { readFile, access, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { chromium } from "playwright";
import { build } from "esbuild";
const hookBundle = (
  await build({
    stdin: {
      contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {useWorkspace} from './web/src/workspace/useWorkspace';function Harness(){const workspace=useWorkspace();window.workspace=workspace;return <p>{workspace.selection?.guid}:{JSON.stringify(workspace.properties)}</p>}createRoot(document.getElementById('root')).render(<React.StrictMode><Harness/></React.StrictMode>);`,
      resolveDir: process.cwd(),
      loader: "tsx",
    },
    bundle: true,
    format: "esm",
    write: false,
    plugins: [
      {
        name: "isolated-hook-import",
        setup(b) {
          b.onResolve({ filter: /^\.\.\/model$/ }, () => ({
            path: "model",
            namespace: "test-model",
          }));
          b.onLoad({ filter: /.*/, namespace: "test-model" }, () => ({
            contents:
              'export async function importModel(){throw new Error("not used in hook test")}',
            loader: "js",
          }));
        },
      },
    ],
  })
).outputFiles[0].contents;
let present = true;
try {
  await access("web/src/workspace/App.tsx");
} catch {
  present = false;
}
assert.ok(
  present,
  "native React workspace is missing: browser upload, alignment and review workflow must be implemented",
);
const identity = () =>
  Array.from({ length: 4 }, (_, i) =>
    Array.from({ length: 4 }, (_, j) => +(i === j)),
  );
const project = (id: string, name: string) => ({
  projectId: id,
  id,
  name,
  status: "awaiting-assets",
  model_assets: null,
  scan_asset: null,
  alignment: {
    matrix: identity(),
    revision: 0,
    confirmed: false,
    rms_mm: null,
    residuals_mm: [],
  },
  active_run: null,
  runs: [],
  findings: [],
  scan_summary: null,
  model_summary: null,
});
let active: any = null;
const projects: any[] = [];
const blobs = new Map<string, Buffer>();
let results: any = null;
let conversionRequests = 0;
let rejectConversion = false;
let exportedAll: boolean | undefined;
let comparisons = 0;
let releaseCreation: (() => void) | undefined;
const job = { status: "idle", stage: "Ready", error: null };
const state = () => ({ project: active, job });
const body = async (req: any) => {
  const parts = [];
  for await (const b of req) parts.push(b);
  return Buffer.concat(parts);
};
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url!, "http://local");
    const path = url.pathname;
    if (path === "/hook") {
      res.setHeader("Content-Type", "text/html");
      res.end(
        '<div id="root"></div><script type="module" src="/hook.js"></script>',
      );
      return;
    }
    if (path === "/hook.js") {
      res.setHeader("Content-Type", "application/javascript");
      res.end(hookBundle);
      return;
    }
    const json = (v: any) => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(v));
    };
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'",
    );
    if (path === "/api/state") return json(state());
    if (path === "/api/workspaces" && req.method === "GET")
      return json(
        projects.map(({ id, name, status }) => ({
          projectId: id,
          name,
          status,
        })),
      );
    if (path === "/api/workspaces" && req.method === "POST") {
      const b = JSON.parse((await body(req)).toString());
      active = project("p" + (projects.length + 1), b.name);
      projects.push(active);
      const created = active;
      if (b.name === "Delayed creation") {
        await new Promise<void>((resolve) => { releaseCreation = resolve; });
      }
      return json({
        projectId: created.id,
        name: created.name,
        status: created.status,
      });
    }
    if (path.match(/^\/api\/workspaces\/[^/]+\/open$/)) {
      active = projects.find((p) => p.id === path.split("/")[3]);
      return json(state());
    }
    if (path === "/api/model-assets") {
      const data = await new Response(await body(req), {
        headers: { "Content-Type": req.headers["content-type"]! },
      }).formData();
      const manifest = JSON.parse(String(data.get("manifest")));
      const artifacts: any = {};
      for (const key of ["ifc", "fragments", "mesh"]) {
        const file = data.get(key) as File;
        const id = active.id + "-" + key;
        blobs.set(id, Buffer.from(await file.arrayBuffer()));
        artifacts[key] = { artifactId: id, ...manifest.artifacts[key] };
      }
      active.model_assets = { kind: "stored", manifest, artifacts };
      active.status = active.scan_asset ? "ready" : "awaiting-assets";
      return json(active.model_assets);
    }
    if (path === "/api/scan-assets") {
      await body(req);
      active.scan_asset = {
        scanVersionId: "s1",
        sourceSha256: "scan",
        artifact: { artifactId: "scan", sha256: "scan", byteLength: 10 },
      };
      active.status = active.model_assets ? "ready" : "awaiting-assets";
      return json({ scanVersionId: "s1", sourceSha256: "scan", job });
    }
    if (path.startsWith("/api/assets/")) {
      const bytes = blobs.get(path.split("/").pop()!);
      if (!bytes) {
        res.writeHead(404);
        return res.end();
      }
      return res.end(bytes);
    }
    if (path === "/api/geometry")
      return json({
        model: {
          elements: active.model_assets?.manifest.elements ?? [],
          bounds: [
            [0, 0, 0],
            [1, 1, 1],
          ],
        },
        scan: {
          points: [
            [12, -4, 30],
            [12, -4, 30.01],
            [12, -4, 30.04],
          ],
          bounds: [
            [12, -4, 30],
            [12, -4, 30.04],
          ],
          sample_count: 3,
          valid_count: 3,
          preview_count: 3,
          preview_sampled: false,
        },
        alignment: active.alignment,
      });
    if (path.startsWith("/api/alignment")) {
      await body(req);
      active.alignment = {
        ...active.alignment,
        confirmed: path.endsWith("confirm"),
        revision: active.alignment.revision + 1,
      };
      if (!path.endsWith("confirm")) active.active_run = null;
      return json(active.alignment);
    }
    if (path === "/api/compare") {
      const settings = JSON.parse((await body(req)).toString());
      assert.equal(settings.tolerance_mm, 20);
      assert.equal(settings.max_points, 5000);
      assert.equal(active.alignment.confirmed, true);
      comparisons++;
      results = {
        id: "run1",
        modelVersionId: active.model_assets.manifest.modelVersionId,
        scanVersionId: "s1",
        sample_count: 3,
        tolerance_mm: 20,
        points: [
          [1000010, 2000006, 33],
          [1000010.5, 2000006, 33.01],
          [1000011, 2000006, 33.04],
        ],
        distances_mm: [0, 10, 40],
        element_indices: [0, 0, 0],
        suspect: [false, false, true],
      };
      active.active_run = "run1";
      active.runs = [results];
      return json({ job });
    }
    if (path === "/api/results") return json(results);
    if (path.startsWith("/api/findings")) {
      const b = JSON.parse((await body(req)).toString());
      const existing = active.findings.find(
        (f: any) => f.id === path.split("/")[3],
      );
      if (!existing) {
        assert.equal(b.run_id, results.id, "new review must identify the run displayed to the reviewer");
      }
      const f = {
        ...existing,
        ...b,
        id: existing?.id ?? "f1",
        sample_index: existing?.sample_index ?? b.sample_index,
        run_id: "run1",
      };
      active.findings = [f];
      return json(f);
    }
    if (path === "/api/export.csv") {
      exportedAll = url.searchParams.get("include_all") === "true";
      res.setHeader("Content-Type", "text/csv");
      return res.end(
        "guid,modelVersionId,state,notes\n" +
          active.model_assets.manifest.elements[0].guid +
          "," +
          active.model_assets.manifest.modelVersionId +
          ",confirmed,Review proof",
      );
    }
    if (path === "/model-import-worker.js") {
      conversionRequests++;
      if (rejectConversion) {
        res.writeHead(500);
        return res.end("worker unavailable");
      }
    }
    const root = resolve("web/dist");
    const file = resolve(root, path === "/" ? "index.html" : "." + path);
    if (!file.startsWith(root + sep)) {
      res.writeHead(403);
      return res.end();
    }
    const mime: Record<string, string> = {
      ".html": "text/html",
      ".js": "application/javascript",
      ".mjs": "application/javascript",
      ".wasm": "application/wasm",
      ".css": "text/css",
      ".woff2": "font/woff2",
    };
    res.setHeader(
      "Content-Type",
      mime[extname(file)] ?? "application/octet-stream",
    );
    res.end(await readFile(file));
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
  args: ["--use-angle=swiftshader", "--enable-webgl"],
});
try {
  const page = await browser.newPage({
    acceptDownloads: true,
    viewport: { width: 1500, height: 1000 },
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.log("PAGEERROR", e.stack);
  });
  await page.addInitScript(() => {
    const Native = window.Worker;
    (window as any).__workers = { created: 0, terminated: 0 };
    window.Worker = class extends Native {
      ended = false;
      constructor(url: string | URL, opts?: WorkerOptions) {
        super(url, opts);
        (window as any).__workers.created++;
      }
      terminate() {
        if (!this.ended) {
          (window as any).__workers.terminated++;
          this.ended = true;
        }
        super.terminate();
      }
    };
  });
  await page.goto(`http://127.0.0.1:${(server.address() as any).port}`);
  await page.getByRole("heading", { name: "Model & site review" }).waitFor();
  assert.equal(await page.locator("iframe").count(), 0);
  assert.equal(await page.locator("input[type=file]").count(), 2);
  assert.equal(await page.getByPlaceholder("IFC path").count(), 0);
  assert.match(
    await page.locator("body").evaluate((e) => getComputedStyle(e).fontFamily),
    /Poppins/,
  );
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  assert.equal(
    await page.getByRole("button", { name: "Run comparison" }).isDisabled(),
    true,
  );
  await page.getByPlaceholder("Project name").fill("Browser proof");
  await page.getByRole("button", { name: "Create project" }).click();
  await page
    .getByRole("heading", { name: "Browser proof", exact: true })
    .waitFor();
  // Worker failure does not lose project state or prevent a retry.
  rejectConversion = true;
  await page
    .getByLabel("Upload IFC model")
    .setInputFiles("tests/fixtures/placed-mm.ifc");
  await page.getByRole("alert").waitFor();
  assert.equal(
    await page
      .getByRole("heading", { name: "Browser proof", exact: true })
      .count(),
    1,
  );
  rejectConversion = false;
  await page
    .getByLabel("Upload IFC model")
    .setInputFiles("tests/fixtures/placed-mm.ifc");
  await page
    .locator(".viewport[data-ready=true] canvas")
    .waitFor({ timeout: 120000 });
  assert.equal(await page.locator(".viewport canvas").count(), 1);
  const tree = page.getByRole("tree", { name: "IFC spatial hierarchy" });
  await tree.waitFor();
  await page.getByLabel("Search model by name, class or GUID").fill("ifcwall");
  await tree.getByRole("button", { name: "IFCWALL Proof IfcWall", exact: true }).click();
  await page.locator(".identity").waitFor();
  assert.equal(await tree.getByText("IFCSLAB", { exact: true }).count(), 0);
  const wallGuid = active.model_assets.manifest.elements.find((e: any) => e.type === "IFCWALL").guid;
  await page.getByLabel("Search model by name, class or GUID").fill(wallGuid);
  await tree.getByRole("button", { name: "IFCWALL Proof IfcWall", exact: true }).waitFor();
  await page.getByLabel("Search model by name, class or GUID").fill("Proof IfcWall");
  await tree.getByRole("button", { name: "IFCWALL Proof IfcWall", exact: true }).waitFor();
  await page.getByLabel("Search model by name, class or GUID").fill("");
  await tree.getByRole("button", { name: "Collapse Coordinate proof", exact: true }).click();
  assert.equal(await tree.getByText("IFCWALL", { exact: true }).count(), 0);
  await tree.getByRole("button", { name: "Expand Coordinate proof", exact: true }).click();
  await tree.getByRole("button", { name: /IFCPROJECT/ }).click();
  assert.equal(await page.getByRole("button", { name: "Focus", exact: true }).isDisabled(), true);
  await page.locator(".properties").filter({ hasText: "IFCPROJECT" }).waitFor();
  await page.getByLabel("Upload site scan").setInputFiles({
    name: "proof.e57",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("fixture-service-decoded-scan"),
  });
  await page.waitForFunction(() =>
    document
      .querySelector(".asset-status")
      ?.textContent?.includes("Scan saved"),
  );
  await page.getByRole("button", { name: "Alignment", exact: true }).click();
  for(const side of ['scan','model']){
    await page.getByLabel(`Pair 2 ${side} X`,{exact:true}).fill('1');
    await page.getByLabel(`Pair 3 ${side} Y`,{exact:true}).fill('1');
  }
  await page.getByRole('button',{name:'Solve pairs'}).click();
  await page.waitForFunction(()=>document.querySelector('.header-status')?.textContent?.startsWith('Ready'));
  await page.getByRole('button',{name:'Reset',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.header-status')?.textContent?.startsWith('Ready'));
  await page.getByRole("button", { name: "Confirm alignment" }).click();
  await page.getByText("Confirmed", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await page.getByRole("button", { name: "Run comparison" }).click();
  await page.waitForFunction(() =>
    document.querySelector(".header-status")?.textContent?.startsWith("Ready"),
  );
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await page.getByLabel("Measured sample").waitFor();
  assert.equal(comparisons, 1);
  const version = active.model_assets.manifest.modelVersionId;
  const guid = active.model_assets.manifest.elements[0].guid;
  await page.getByLabel("Measured sample").selectOption("2");
  await page.locator(".identity").waitFor();
  assert.match(await page.locator(".identity").innerText(), new RegExp(guid));
  assert.match(
    await page.locator(".identity").innerText(),
    new RegExp(version),
  );
  await page.locator(".properties").filter({ hasText: "Name" }).waitFor();
  const before = active.active_run;
  const measured=JSON.stringify(results);
  assert.equal(await page.getByLabel('Enable heat map').count(),1,'Missing native heat map controls');
  await page.getByLabel('Enable heat map').check();
  await page.getByLabel('Heat map direction').selectOption('scan');
  await page.getByLabel('Colour tolerance (mm)').fill('10');
  await page.getByLabel('Heat map distance legend').waitFor();
  const ticks=await page.locator('.heatmap-ticks').evaluate(element=>{
    const box=element.getBoundingClientRect();
    return Array.from(element.children).map(child=>{const tick=child.getBoundingClientRect();return (tick.left+tick.width/2-box.left)/box.width;});
  });
  assert.ok(Math.abs(ticks[1]-.25)<.01&&Math.abs(ticks[2]-.5)<.01,'Legend labels do not align with colour thresholds');
  await page.getByRole('button',{name:'Scan',exact:true}).click();
  await page.waitForTimeout(100);
  const heatImage=await page.locator('.viewport canvas').screenshot();
  const coloured=await page.evaluate(async(base64)=>{
    const image=new Image();image.src='data:image/png;base64,'+base64;await image.decode();
    const c=document.createElement('canvas');c.width=image.width;c.height=image.height;const ctx=c.getContext('2d')!;ctx.drawImage(image,0,0);
    const pixels=ctx.getImageData(0,0,c.width,c.height).data;let count=0;
    for(let i=0;i<pixels.length;i+=4)if(pixels[i+1]>100&&pixels[i+1]>pixels[i+2]*1.1)count++;
    return count;
  },heatImage.toString('base64'));
  assert.ok(coloured>0,'Scan display must contain green/yellow heat points');
  await page.getByLabel('Heat map direction').selectOption('model');
  await page.getByText(/surface patches/).waitFor();
  assert.match(await page.locator('.heatmap-panel').innerText(),/compared scan sample/i);
  const workerCounts=await page.evaluate(()=>(window as any).__workers);
  await page.getByLabel('Colour tolerance (mm)').fill('40');
  assert.deepEqual(await page.evaluate(()=>(window as any).__workers),workerCounts,'Colour edits recomputed support');
  await page.route('**/heatmap-worker.js',route=>route.abort());
  await page.getByLabel('Surface spacing (mm)').fill('200');
  await page.getByText(/Heat map worker failed/).waitFor();
  const failedCounts=await page.evaluate(()=>(window as any).__workers);
  assert.equal(failedCounts.created-failedCounts.terminated,workerCounts.created-workerCounts.terminated,'Failed heat map worker leaked');
  await page.unroute('**/heatmap-worker.js');
  await page.getByRole('button',{name:'Retry heat map'}).click();
  await page.getByText(/surface patches/).waitFor();
  let sawDelayed!:()=>void;
  const delayed=new Promise<void>(resolve=>{sawDelayed=resolve;});
  await page.route('**/heatmap-worker.js',async route=>{sawDelayed();await new Promise(r=>setTimeout(r,400));await route.continue().catch(()=>{});});
  await page.getByLabel('Surface spacing (mm)').fill('300');
  await delayed;
  await page.getByLabel('Enable heat map').uncheck();
  await page.unroute('**/heatmap-worker.js');
  await page.waitForTimeout(450);
  assert.equal(await page.getByText(/surface patches/).count(),0,'Cancelled support published');
  const cancelledCounts=await page.evaluate(()=>(window as any).__workers);
  assert.equal(cancelledCounts.created-cancelledCounts.terminated,workerCounts.created-workerCounts.terminated,'Cancelled worker leaked');
  assert.equal(active.active_run,before);
  assert.equal(JSON.stringify(results),measured);
  await page.getByLabel('Enable heat map').uncheck();
  await page.getByRole("button", { name: "Model", exact: true }).click();
  await page.getByLabel("Category colours").check();
  await page.getByLabel("Camera preset").selectOption("top");
  await page.getByLabel("Z clip (m)").fill("30");
  await page.getByRole("button", { name: "Focus", exact: true }).click();
  await page.getByRole("button", { name: "Isolate", exact: true }).click();
  await page.getByRole("button", { name: "Show all", exact: true }).click();
  await page.getByRole("button", { name: "Overlay", exact: true }).click();
  assert.equal(active.active_run, before);
  assert.equal(results.sample_count, 3);
  await page.getByLabel("Review notes", { exact: true }).fill("Review proof");
  await page.getByRole("button", { name: "Confirm finding" }).click();
  await page.getByText("State: confirmed", { exact: true }).waitFor();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV" }).click();
  const download = await downloadPromise;
  assert.equal(download.suggestedFilename(), "hemyrso-findings.csv");
  assert.equal(exportedAll, false);
  const conversions = conversionRequests;
  await page.reload();
  await page
    .locator(".viewport[data-ready=true] canvas")
    .waitFor({ timeout: 120000 });
  await page.getByLabel("Measured sample").selectOption("2");
  await page.getByText("State: confirmed", { exact: true }).waitFor();
  assert.equal(
    await page.getByLabel("Review notes", { exact: true }).inputValue(),
    "Review proof",
  );
  assert.equal(
    conversionRequests,
    conversions,
    "reopen must use persisted Fragments",
  );
  assert.equal(
    await page.locator(".viewport canvas").count(),
    1,
    "StrictMode must not duplicate canvas",
  );
  await page.locator(".properties").filter({ hasText: "Name" }).waitFor();
  await mkdir("output/playwright", { recursive: true });
  await page.screenshot({
    path: "output/playwright/workspace-desktop.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    true,
    "mobile workspace overflow",
  );
  await page.screenshot({
    path: "output/playwright/workspace-mobile.png",
    fullPage: true,
  });
  await page.getByLabel('Review notes',{exact:true}).press('f');
  assert.equal(await page.getByLabel('Review notes',{exact:true}).inputValue(),'Review prooff','F must remain editable in notes');
  await page.getByRole('button',{name:'Alignment',exact:true}).click();
  await page.getByRole('button',{name:'Reset',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.header-status')?.textContent?.startsWith('Ready'));
  await page.getByRole('button',{name:'Review',exact:true}).click();
  await page.getByLabel('Saved review notes f1',{exact:true}).fill('Historical review persists');
  await page.getByRole('button',{name:'Dismiss saved review'}).click();
  await page.waitForFunction(()=>document.querySelector('.saved-review')?.textContent?.includes('dismissed'));
  assert.equal(active.findings[0].notes,'Historical review persists');
  await page.keyboard.press('Tab');await page.keyboard.press('f');
  // Replacement cancels the conversion before publication, and rapid open only renders the final project.
  await page.setViewportSize({ width: 1500, height: 1000 });
  await page
    .getByLabel("Upload IFC model")
    .setInputFiles("tests/fixtures/placed-mm.ifc");
  await page.getByRole("button", { name: "Cancel upload" }).click();
  await page.waitForFunction(() =>
    document
      .querySelector(".header-status")
      ?.textContent?.includes("cancelled"),
  );
  await page.getByPlaceholder("Project name").fill("Second project");
  await page.getByRole("button", { name: "Create project" }).click();
  await page
    .getByRole("heading", { name: "Second project", exact: true })
    .waitFor()
    .catch(async (e) => {
      console.log("DEBUG", active, await page.locator("body").innerText());
      throw e;
    });
  await page.locator(".viewport canvas").waitFor({ state: "detached" });
  await page.getByLabel("Active project").selectOption("p1");
  await page.getByLabel("Active project").selectOption("p2");
  await page
    .getByRole("heading", { name: "Second project", exact: true })
    .waitFor()
    .catch(async (e) => {
      console.log("DEBUG", active, await page.locator("body").innerText());
      throw e;
    });
  assert.equal(await page.locator(".identity").count(), 0);
  await page.locator(".viewport canvas").waitFor({ state: "detached" });
  await page.waitForFunction(() => {
    const w = (window as any).__workers;
    return w.created === w.terminated;
  });
  active = projects[0];
  const harness = await browser.newPage();
  await harness.addInitScript("window.__name=(value)=>value");
  await harness.goto(`http://127.0.0.1:${(server.address() as any).port}/hook`);
  await harness.waitForFunction(
    () => !!(window as any).workspace?.state?.project?.model_assets,
  );
  await harness.evaluate(async () => {
    const w = () => (window as any).workspace;
    const pending: Record<string, (p: unknown) => void> = {};
    w().setRuntime({
      getNavigation: async () => ({guid: "stub", name: "Stub", type: "IFCPROJECT", renderable: false, children: []}),
      getProperties: (guid: string) =>
        new Promise((resolve) => {
          pending[guid] = resolve;
        }),
      setScan() {},
      setAlignment() {},
      setResults() {},
    });
    while (!w().runtime) await new Promise((r) => setTimeout(r, 10));
    const p = w().state.project;
    const guids = p.model_assets.manifest.elements.map((e: any) => e.guid);
    if (guids.length < 2) throw Error("two-element fixture required");
    const a = w().selected({
      projectId: p.id,
      modelVersionId: p.model_assets.manifest.modelVersionId,
      guid: guids[0],
    });
    const b = w().selected({
      projectId: p.id,
      modelVersionId: p.model_assets.manifest.modelVersionId,
      guid: guids[1],
    });
    pending[guids[1]]({ source: "latest" });
    await b;
    pending[guids[0]]({ source: "stale" });
    await a;
  });
  await harness.waitForFunction(
    () => (window as any).workspace.properties?.source === "latest",
  );
  // A creation response that arrives after an explicit switch must not reopen its project.
  await harness.evaluate(() => (window as any).workspace.create("Delayed creation"));
  while (!releaseCreation) await new Promise((resolve) => setTimeout(resolve, 5));
  await harness.evaluate(() => (window as any).workspace.open("p2"));
  await harness.waitForFunction(() => (window as any).workspace.state?.project?.id === "p2");
  const creationResponse = harness.waitForResponse((r) => r.url().endsWith("/api/workspaces") && r.request().method() === "POST");
  releaseCreation();
  await creationResponse;
  await harness.waitForResponse((r) => r.url().endsWith("/api/workspaces") && r.request().method() === "GET");
  await harness.waitForTimeout(50);
  assert.equal(await harness.evaluate(() => (window as any).workspace.state?.project?.id), "p2", "delayed creation must preserve the newer explicit project selection");
  assert.deepEqual(errors, []);
  console.log(
    "PASS native production CSP workspace: upload/conversion, real canvas/GUID properties, alignment gate, comparison, display controls, review/export/reopen, cancellation, worker failure, rapid switch, responsive layout",
  );
} finally {
  await browser.close();
  await new Promise<void>((r) => server.close(() => r()));
}
