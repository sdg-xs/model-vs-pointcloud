import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { createServer } from "node:http";
import { resolve, extname, sep } from "node:path";

// Execute the actual lifecycle with controlled failures and response ordering.
async function lifecycleRegressions() {
  const elements = new Map();
  const element = () => ({
    textContent: "", value: "0", hidden: false, checked: false,
    dataset: {}, validity: { valid: true }, children: [],
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    setAttribute() {}, removeAttribute() {}, addEventListener() {}, dispatchEvent() {},
  });
  const graphics = { geometry: null, results: null };
  const viewer = {
    load(value) { graphics.geometry = value; },
    setResults(value) { graphics.results = value; },
    clear() { graphics.geometry = graphics.results = null; },
    setAlignment() {}, setRegion() {}, clearSelection() {}, visibility() {},
    selectPoint() {}, setMode() {}, fit() {},
  };
  const identity = [[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]];
  const project = (id) => ({ id, name: id, status: "ready", alignment: {matrix: identity, revision: 1, confirmed: true, rms_mm: null}, active_run: `run-${id}`, findings: [] });
  let current = project("A"), failResults = false, jobStatus = "ready";
  const geometry = { model: {bounds: [[0,0,0],[1,1,1]], elements: [{type: "IfcWall"}]}, scan: {points: [[0,0,0]], valid_count: 1, bounds: [[0,0,0],[1,1,1]]} };
  const context = vm.createContext({
    document: {getElementById(id) { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); }, createElement: element},
    createViewer: () => viewer, createIfcPanel: () => ({load() {}, dispose() {}, select() {}, evidence() {}}), createViewControls: () => ({reset() {}}), setTimeout, clearTimeout, console,
    fetch: async (url) => {
      const path = url.split("/").pop();
      if (path === "results" && failResults) throw Error("simulated result fetch failure");
      const value = path === "state" ? {project: structuredClone(current), job: {status: jobStatus}} : path === "geometry" ? {...geometry, owner: current.id, alignment: current.alignment} : {id: current.active_run, alignment_revision: 1, points: [[0,0,0]], distances_mm: [30], suspect: [true], tolerance_mm: 20, element_indices: [0], sample_count: 1, warnings: []};
      return {ok: true, json: async () => value};
    },
  });
  let source = await readFile("frontend/app.js", "utf8");
  source = source.replace(/^import .*;$/gm, "");
  source = source.slice(0, source.lastIndexOf('refresh().catch'));
  vm.runInContext(source, context);
  await vm.runInContext("refresh()", context);
  vm.runInContext("selectSample(0); pairs.push({source:[0,0,0],target:[0,0,0]}); pendingSource=[1,2,3]", context);
  const retainedGeometry = graphics.geometry;
  for (const status of ["running", "failed", "ready"]) {
    jobStatus = status;
    await vm.runInContext("refresh()", context);
    assert.equal(graphics.geometry, retainedGeometry, "comparison jobs retain imported geometry");
    assert.equal(vm.runInContext("pairs.length", context), 1, "comparison jobs retain control pairs");
    assert.equal(elements.get("compare").disabled, status === "running", "failed comparisons allow retry");
  }
  current = project("B");
  failResults = true;
  await assert.rejects(vm.runInContext("refresh()", context), /simulated/);
  vm.runInContext("updateButtons()", context);
  assert.equal(elements.get("inspect-sample").disabled, true, "failed B load must not expose A samples");
  assert.equal(elements.get("save-finding").disabled, true);
  assert.equal(graphics.results, null);
  assert.equal(vm.runInContext("pairs.length", context), 0);
  assert.equal(vm.runInContext("pendingSource", context), null);
  current.status = "invalid";
  await vm.runInContext("refresh()", context);
  assert.equal(graphics.geometry, null, "invalid geometry must be removed from viewer");

  // Hold an old state response while a newer refresh finishes.
  failResults = false;
  current = project("C");
  const normalFetch = context.fetch;
  let release;
  context.fetch = (url, options) => {
    if (url === "/api/state") {
      context.fetch = normalFetch;
      return new Promise((resolve) => { release = () => resolve({ok:true,json:async()=>({project:project("OLD"),job:{status:"ready"}})}); });
    }
    return normalFetch(url, options);
  };
  const oldRefresh = vm.runInContext("refresh()", context);
  await vm.runInContext("refresh()", context);
  release();
  await oldRefresh;
  assert.equal(vm.runInContext("state.project.id", context), "C", "out-of-order state response must be ignored");
  assert.equal(vm.runInContext("results.id", context), "run-C");
  for (const endpoint of ["geometry", "results"]) {
    current = project(`old-${endpoint}`);
    let releaseResponse, started;
    const waiting = new Promise((resolve) => { started = resolve; });
    context.fetch = async (url, options) => {
      const response = await normalFetch(url, options);
      if (url === `/api/${endpoint}`) {
        context.fetch = normalFetch;
        return new Promise((resolve) => { releaseResponse = () => resolve(response); started(); });
      }
      return response;
    };
    const old = vm.runInContext("refresh()", context);
    await waiting;
    current = project(`new-${endpoint}`);
    await vm.runInContext("refresh()", context);
    releaseResponse();
    await old;
    assert.equal(vm.runInContext("results.id", context), `run-new-${endpoint}`);
    assert.equal(graphics.geometry.owner, `new-${endpoint}`);
  }
  current = project("mismatch");
  context.fetch = async (url, options) => {
    const response = await normalFetch(url, options);
    if (url === "/api/results") return {ok:true,json:async()=>({...await response.json(),alignment_revision:999})};
    return response;
  };
  await assert.rejects(vm.runInContext("refresh()", context), /no longer match/);
  vm.runInContext("updateButtons()", context);
  assert.equal(elements.get("inspect-sample").disabled, true);
  assert.equal(graphics.results, null);
  console.log("PASS: project failure, graphics disposal, correspondence reset, and out-of-order refresh regressions.");
}
await lifecycleRegressions();

async function ifcResponseRegressions() {
  const elements = new Map();
  const element = () => ({textContent:"",value:"",style:{},children:[],append(...values){this.children.push(...values);},replaceChildren(...values){this.children=values;this.textContent="";},setAttribute(){}});
  const workers = [];
  const context = vm.createContext({
    document: {createElement:element}, setTimeout, clearTimeout,
    Worker: class { constructor(){workers.push(this);} postMessage(){} terminate(){} },
  });
  let source = await readFile("frontend/ifc-panel.js","utf8");
  source = source.replace("export function", "function");
  vm.runInContext(source,context);
  context.host = {querySelector(selector){if(!elements.has(selector))elements.set(selector,element());return elements.get(selector);}};
  vm.runInContext('panel=createIfcPanel(host,null,()=>null,()=>{})',context);
  const geometry={model:{elements:[{guid:"CURRENT",type:"IfcWall",name:"Current"}]}};
  context.geometry=geometry;
  vm.runInContext('panel.load("A",geometry)',context);
  const stale=workers[0].onmessage;
  vm.runInContext('panel.load("B",geometry)',context);
  const tree=(guid)=>({GlobalId:{value:guid},Name:{value:guid},type:"IFCPROJECT",children:[]});
  stale({data:{type:"load",project:"A",value:tree("STALE")}});
  assert.match(elements.get("#ifc-status").textContent,/Reading local IFC structure/);
  workers[1].onmessage({data:{type:"load",project:"B",value:tree("CURRENT")}});
  assert.match(elements.get("#ifc-status").textContent,/navigation entries/);
  vm.runInContext('panel.select("CURRENT")',context);
  const token=0;
  // Even a matching GUID from an old worker cannot replace current properties.
  stale({data:{type:"properties",project:"A",guid:"CURRENT",token,value:{guid:"CURRENT"}}});
  assert.match(elements.get("#ifc-properties").textContent,/Reading IFC properties/);
  vm.runInContext('panel.dispose()',context);
  context.Worker = class { constructor() { throw Error("worker unavailable"); } };
  assert.doesNotThrow(() => vm.runInContext('panel.load("C",geometry)', context), "worker startup failure must not interrupt scan review");
  assert.match(elements.get("#ifc-status").textContent, /IFC data unavailable.*worker unavailable/);
  vm.runInContext('panel.dispose()',context);
  console.log("PASS: stale IFC worker responses cannot populate a replacement project.");
}
await ifcResponseRegressions();


// Chrome attachment downloads can bypass Playwright routing. Serve the download
// from a real local fixture, independent of whichever project the live app has open.
const fixture = createServer(async (request,response) => {
  if (request.url.startsWith("/api/export.csv")) {
    response.writeHead(200,{"Content-Type":"text/csv","Content-Disposition":'attachment; filename="bimvscloud-findings.csv"'});
    response.end("id,notes\nfinding-smoke,checked"); return;
  }
  try {
    const directory=resolve("frontend/dist"), path=resolve(directory,"."+(request.url==="/"?"/index.html":new URL(request.url,"http://localhost").pathname));
    if (!path.startsWith(directory+sep)) throw Error("Asset outside fixture");
    response.setHeader("Content-Type", ({".html":"text/html",".js":"application/javascript",".css":"text/css",".woff2":"font/woff2"})[extname(path)] || "application/octet-stream");
    response.setHeader("Content-Security-Policy","default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'");
    response.end(await readFile(path));
  } catch {response.writeHead(404);response.end();}
});
await new Promise(resolve=>fixture.listen(0,"127.0.0.1",resolve));
const fixtureURL=`http://127.0.0.1:${fixture.address().port}`;
const browser = await chromium.launch({
  executablePath:
    process.env.CHROME_PATH ||
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
  args: ["--use-angle=swiftshader", "--enable-webgl"],
});
const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
// The actual parser is exercised by test:ifc; this fixture keeps UI state deterministic.
await page.addInitScript(() => {
  window.Worker = class {
    postMessage(request) {
      if (request.type === "load") {
        this.project = request.project;
        setTimeout(() => this.onmessage?.({data:{type:"load",project:this.project,token:request.token,value:{expressID:1,type:"IFCPROJECT",Name:{value:"Test project"},GlobalId:{value:"TEST-PROJECT"},children:[{expressID:2,type:"IFCSLAB",Name:{value:"Test slab"},GlobalId:{value:"TEST-WALL"},children:[]}]}}}), 10);
      } else setTimeout(() => this.onmessage?.({data:{...request, project:this.project,value:{guid:request.guid,attributes:{GlobalId:{value:request.guid},Name:{value:"Test slab"}},propertySets:[],typePropertySets:[],materials:[],typeMaterials:[],types:[]}}}), 10);
    }
    terminate() { this.onmessage = null; }
  };
});
const errors = [];
const remoteRequests = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("request", (request) => {
  if (!["127.0.0.1", "localhost"].includes(new URL(request.url()).hostname))
    remoteRequests.push(request.url());
});
const alignment = {
  matrix: [
    [1, 0, 0, 0],
    [0, 1, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 1],
  ],
  confirmed: false,
  revision: 0,
  residuals_mm: [],
  rms_mm: null,
};
const model = {
  vertices: [
    [0, 0, 0],
    [4, 0, 0],
    [4, 4, 0],
    [0, 4, 0],
  ],
  faces: [
    [0, 1, 2],
    [0, 2, 3],
  ],
  triangle_elements: [0, 0],
  elements: [{ guid: "TEST-WALL", type: "IfcSlab", name: "Test slab" }],
  bounds: [
    [0, 0, 0],
    [4, 4, 0],
  ],
};
const scan = {
  points: [
    [0, 0, 0.04],
    [4, 0, 0.01],
    [0, 4, 0],
  ],
  bounds: [
    [0, 0, 0],
    [4, 4, 0.04],
  ],
  sample_count: 3,
  preview_count: 3,
  valid_count: 100,
  declared_count: 101,
  voxel_m: 0.02,
  max_points: 250000,
  preview_sampled: true,
  stations: [{ index: 0, declared: 101, valid: 100 }],
};
let project = null,
  running = 0,
  comparison = null,
  resultFailure = false;
const job = () => ({
  status: running ? "running" : project ? "ready" : "idle",
  stage: running ? "Decoding Gaussian centres 0-100 of 100" : "Ready",
  error: null,
});
await page.context().route("**/api/**", async (route) => {
  const request = route.request(),
    url = new URL(request.url()),
    body = request.postDataJSON();
  let response;
  if (url.pathname === "/api/state") {
    if (running) running--;
    response = {
      project,
      job: job(),
      defaults: {
        ifc_path: "model.ifc",
        scan_path: "scan.ply",
        output_dir: "local-project",
      },
    };
  } else if (url.pathname === "/api/project") {
    project = {
      id: "smoke",
      name: "Smoke project",
      output_dir: body.output_dir,
      model_summary: { warnings: ["One unsupported item remains unassessed"] },
      scan_summary: {
        warnings: ["Bounded analysis sample"],
        valid_count: 100,
        excluded_count: 1,
        sample_count: 3,
      },
      alignment,
      findings: [],
      runs: [],
      active_run: null,
    };
    running = 2;
    response = { job: job() };
  } else if (url.pathname === "/api/project/open") {
    project = {...project, id: "project-B", name: "Project B", findings: [], active_run: "run-B", status: body.output_dir === "invalid-project" ? "invalid" : "ready"};
    resultFailure = true;
    response = {project, job: job()};
  } else if (url.pathname === "/api/geometry")
    response = { model, scan, alignment };
  else if (url.pathname === "/api/alignment/confirm") {
    alignment.confirmed = true;
    response = alignment;
  } else if (url.pathname === "/api/alignment") {
    assert.deepEqual(body.source_points, [
      [0, 0, 0],
      [4, 0, 0],
      [0, 4, 0],
    ]);
    assert.deepEqual(body.target_points, body.source_points);
    alignment.confirmed = false;
    alignment.revision++;
    alignment.rms_mm = 0;
    alignment.residuals_mm = [0, 0, 0];
    project.active_run = null;
    response = alignment;
  } else if (url.pathname === "/api/compare") {
    assert.equal(alignment.confirmed, true);
    assert.deepEqual(body.bounds, [
      [0, 0, 0],
      [4, 4, 1],
    ]);
    assert.equal(body.max_points, 50);
    project.active_run = "run-smoke";
    comparison = {
      id: "run-smoke",
      points: scan.points,
      distances_mm: [40, 10, 0],
      element_indices: [0, 0, 0],
      suspect: [true, false, false],
      sample_count: 3,
      tolerance_mm: 20,
      voxel_mm: 20,
      max_points: 50,
      bounds: body.bounds,
      warnings: ["Sampled comparison"],
      duration_s: 0.1,
      alignment_revision: alignment.revision,
    };
    running = 2;
    response = { job: job() };
  } else if (url.pathname === "/api/results") {
    if (resultFailure) return route.fulfill({status:500,contentType:"application/json",body:JSON.stringify({detail:"simulated B result fetch failure"})});
    response = comparison;
  }
  else if (url.pathname === "/api/findings") {
    response = {
      ...body,
      id: "finding-smoke",
      run_id: comparison.id,
      guid: "TEST-WALL",
      element_type: "IfcSlab",
      location: comparison.points[body.sample_index],
      distance_mm: comparison.distances_mm[body.sample_index],
      tolerance_mm: 20,
    };
    project.findings.push(response);
  } else if (url.pathname.startsWith("/api/findings/")) {
    Object.assign(project.findings[0], body);
    response = project.findings[0];
  } else if (url.pathname === "/api/export.csv")
    return route.fulfill({
      status: 200,
      body: "id,notes\nfinding-smoke,checked",
      headers: {
        "content-type": "text/csv",
        "content-disposition": 'attachment; filename="bimvscloud-findings.csv"',
      },
    });
  else throw Error(`Unexpected API ${request.method()} ${url.pathname}`);
  await route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(response),
  });
});
try {
  await page.goto(fixtureURL);
  assert.equal(await page.title(), "BIMvsCloud · Scan review");
  assert.equal(await page.getByRole("link", { name: "BIMvsCloud home" }).count(), 1);
  await page.getByLabel("IFC model path").waitFor({ timeout: 5000 });
  assert.equal(
    await page
      .getByRole("button", { name: "Run comparison", exact: true })
      .isDisabled(),
    true,
  );
  await page
    .getByRole("button", { name: "Import sources", exact: true })
    .click();
  await page.getByRole("status").filter({ hasText: "Decoding Gaussian centres" }).waitFor();
  await page
    .getByText("Preview: 3 of 100 valid points", { exact: false })
    .waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "Run comparison", exact: true })
      .isDisabled(),
    true,
  );
  await page
    .getByText("Enter exact correspondence (m)", { exact: true })
    .click();
  for (const point of [
    [0, 0, 0],
    [4, 0, 0],
    [0, 4, 0],
  ]) {
    for (const kind of ["Scan", "Model"])
      for (const [i, axis] of ["X", "Y", "Z"].entries())
        await page
          .getByLabel(`${kind} ${axis} control coordinate (m)`, { exact: true })
          .fill(String(point[i]));
    await page
      .getByRole("button", { name: "Add point pair", exact: true })
      .click();
  }
  await page
    .getByRole("button", { name: "Solve alignment", exact: true })
    .click();
  await page.getByText("Control-pair RMS: 0 mm", { exact: false }).waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "Run comparison", exact: true })
      .isDisabled(),
    true,
  );
  await page
    .getByRole("button", { name: "Confirm alignment", exact: true })
    .click();
  await page.getByLabel("Limit to region").check();
  for (const [axis, min, max] of [
    ["X", 0, 4],
    ["Y", 0, 4],
    ["Z", 0, 1],
  ]) {
    await page
      .getByLabel(`${axis} minimum (m)`, { exact: true })
      .fill(String(min));
    await page
      .getByLabel(`${axis} maximum (m)`, { exact: true })
      .fill(String(max));
  }
  await page.getByLabel("Maximum analysis points").fill("50");
  await page
    .getByRole("button", { name: "Run comparison", exact: true })
    .click();
  await page
    .locator("#run-caption")
    .filter({ hasText: "3 measured samples" })
    .waitFor();
  await page.getByLabel("Measured sample index").fill("0");
  await page
    .getByRole("button", { name: "Inspect sample", exact: true })
    .click();
  await page.locator("#ifc-selected").filter({hasText:"TEST-WALL"}).waitFor();
  await page.getByText("Sampled proximity evidence: 2 / 3", {exact:false}).waitFor();
  await page.getByLabel("Find an element").fill("Test slab");
  await page.locator(".ifc-node").click();
  await page.locator("#ifc-properties").getByText("TEST-WALL", {exact:true}).waitFor();
  await page.getByRole("button", {name:"Focus",exact:true}).click();
  await page.getByRole("button", {name:"Isolate",exact:true}).click();
  await page.getByRole("button", {name:"Show all",exact:true}).click();
  await page.getByLabel("Display",{exact:true}).selectOption("scan");
  assert.equal(await page.locator("#show-model").isChecked(), false);
  await page.getByLabel("Display",{exact:true}).selectOption("model");
  assert.equal(await page.locator("#show-scan").isChecked(), false);
  await page.getByLabel("Display",{exact:true}).selectOption("overlay");
  for (const preset of ["top", "interior", "isometric"]) await page.getByLabel("Camera",{exact:true}).selectOption(preset);
  await page.getByLabel("IFC category colours").uncheck();
  await page.getByLabel("Upper Z cut").check();
  await page.getByLabel("Project Z (m)").fill("-1");
  const viewport = page.locator("#viewport");
  await viewport.scrollIntoViewIfNeeded();
  const area = await viewport.boundingBox();
  await page.mouse.click(area.x + area.width/2, area.y + area.height/2);
  assert.equal(await page.locator("#selection-info").textContent(), "GlobalId: TEST-WALL", "fully clipped surfaces and measurements cannot be picked");
  await page.getByLabel("Upper Z cut").uncheck();
  await page.getByLabel("IFC category colours").check();
  assert.match(await page.locator("#run-info").textContent(), /Run run-smoke.*3 measured samples/);
  await page.getByLabel("Review notes").fill("f");
  await page.getByLabel("Review notes").press("f");
  assert.equal(await page.getByLabel("Review notes").inputValue(), "ff", "F shortcut must preserve editing");
  await page.getByLabel("Review notes").fill('Checked locally, "confirmed".');
  await page.getByLabel("Review state").selectOption("confirmed");
  await page.getByRole("button", { name: "Save finding", exact: true }).click();
  await page.getByRole("button", { name: /TEST-WALL.*confirmed/ }).waitFor();
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download CSV" }).click();
  const downloaded = await download;
  assert.equal(downloaded.suggestedFilename(), "bimvscloud-findings.csv");
  await page.getByRole("button", { name: /TEST-WALL.*confirmed/ }).click();
  await page.getByLabel("Review state").selectOption("dismissed");
  await page.getByRole("button", { name: "Save finding", exact: true }).click();
  await page.getByRole("button", { name: /TEST-WALL.*dismissed/ }).waitFor();
  assert.deepEqual(errors, []);
  assert.deepEqual(remoteRequests, []);
  assert.equal(await page.locator("#viewport canvas").count(), 1);
  assert.equal(
    await page.evaluate(() => getComputedStyle(document.body).fontFamily),
    "Poppins, Arial, sans-serif",
  );
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(300);
  await page.screenshot({ path: ".hemyrso/ui-smoke.png", fullPage: true });
  await page.screenshot({ path: ".hemyrso/ui-smoke-desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.scrollTo(0, 0));
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    true,
  );
  await page.screenshot({
    path: ".hemyrso/ui-smoke-mobile.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 1500, height: 1000 });
  await page.locator("#project-panel").evaluate((panel) => { panel.open = true; });
  await page.locator("#open-project").click();
  await page.getByText("simulated B result fetch failure", {exact:true}).waitFor();
  assert.equal(await page.locator("#inspect-sample").isDisabled(), true);
  assert.equal(await page.locator("#save-finding").isDisabled(), true);
  assert.equal(await page.locator("#run-info").isHidden(), true);
  assert.equal(await page.locator("#pair-list li").count(), 0);
  await page.locator("#project-panel").evaluate((panel) => { panel.open = true; });
  await page.locator("#output-dir").fill("invalid-project");
  await page.locator("#open-project").click();
  await page.locator("#viewer-empty").waitFor({state:"visible"});
  assert.equal(await page.locator("#inspect-sample").isDisabled(), true);
  assert.deepEqual(errors, []);
  assert.deepEqual(remoteRequests, []);
  console.log(
    "PASS: import feedback, alignment, region, reviewed findings, CSV, responsive layout, failed project results and invalid graphics cleanup in real Chrome.",
  );
} finally {
  await browser.close();
  await new Promise(resolve=>fixture.close(resolve));
}
