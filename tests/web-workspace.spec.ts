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
              'export async function importModel(){throw new Error("not used in hook test")} export function isFragmentsFile(){return false}',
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
  uploads: {model: [], scan: []},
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
let projectCount = 0;
const blobs = new Map<string, Buffer>();
const artifactReads = new Map<string, number>();
const scanFixture = (count: number) => {
  const properties = ["x", "y", "z", "f_dc_0", "f_dc_1", "f_dc_2", "opacity",
    "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"];
  const header = Buffer.from(["ply", "format binary_little_endian 1.0", `element vertex ${count}`,
    ...properties.map(name => `property float ${name}`), "end_header", ""].join("\n"));
  const data = Buffer.alloc(count * properties.length * 4);
  for (let i = 0; i < count; i++) {
    const offset = i * properties.length * 4;
    for (const [j, value] of [12 + i % 100 / 1000, -4, 30 + i % 40 / 1000, 1, 0, 0, 7, -3, -3, -3, 1, 0, 0, 0].entries())
      data.writeFloatLE(value, offset + j * 4);
  }
  return Buffer.concat([header, data]);
};
const fullScan = scanFixture(100_003);
const otherScan = scanFixture(7);
let results: any = null;
let conversionRequests = 0;
let rejectConversion = false;
let delayConversion = false;
let exportedAll: boolean | undefined;
let comparisons = 0;
let releaseCreation: (() => void) | undefined;
const job: {status:string; stage:string; error:string|null; kind?:'comparison'} = { status: "idle", stage: "Ready", error: null };
let fullScanC2M = true;
const state = () => ({ project: active, job, measurementEngine: {name: "CCCoreLib C2M", available: true, fullScanC2M} });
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
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'",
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
      active = project("p" + ++projectCount, b.name);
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
    const removal = path.match(/^\/api\/workspaces\/([^/]+)$/);
    if (removal && req.method === "DELETE") {
      const index = projects.findIndex((p) => p.id === removal[1]);
      if (index < 0) {
        res.statusCode = 404;
        return json({ detail: "Workspace not found" });
      }
      projects.splice(index, 1);
      if (active?.id === removal[1]) active = null;
      return json({ projectId: removal[1], deleted: true });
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
      active.uploads.model = [{id: manifest.modelVersionId, name: (data.get("ifc") as File).name, active: true, available: true}];
      active.status = active.scan_asset ? "ready" : "awaiting-assets";
      return json(active.model_assets);
    }
    if (path === "/api/scan-assets") {
      const data = await new Response(await body(req), {
        headers: { "Content-Type": req.headers["content-type"]! },
      }).formData();
      blobs.set("scan", Buffer.from(await (data.get("file") as File).arrayBuffer()));
      blobs.set("scan2", otherScan);
      active.scan_asset = {
        scanVersionId: "s1",
        sourceSha256: "scan",
        artifact: { artifactId: "scan", sha256: "scan", byteLength: fullScan.length },
      };
      active.status = active.model_assets ? "ready" : "awaiting-assets";
      active.scan_summary = {sample_count: 3};
      active.uploads.scan = [
        {id: "s1", name: (data.get("file") as File).name, active: true, available: true},
        {id: "s2", name: "other.ply", active: false, available: true},
      ];
      return json({ scanVersionId: "s1", sourceSha256: "scan", job });
    }
    if (path.match(/^\/api\/workspaces\/[^/]+\/uploads\/scan\/activate$/)) {
      const request = JSON.parse((await body(req)).toString());
      const entry = active.uploads.scan.find((scan: any) => scan.id === request.ids[0]);
      if (!entry) {
        res.writeHead(404);
        return json({detail: "Scan not found"});
      }
      active.uploads.scan.forEach((scan: any) => { scan.active = scan.id === entry.id; });
      active.scan_asset = {...active.scan_asset, scanVersionId: entry.id,
        artifact: {...active.scan_asset.artifact, artifactId: entry.id === "s2" ? "scan2" : "scan"}};
      active.alignment = {...active.alignment, confirmed: false, revision: active.alignment.revision + 1};
      active.active_run = null;
      return json(state());
    }
    if (path.startsWith("/api/assets/")) {
      const id = path.split("/").pop()!;
      artifactReads.set(id, (artifactReads.get(id) ?? 0) + 1);
      if (id === "scan2") await new Promise(resolve => setTimeout(resolve, 200));
      const bytes = blobs.get(id);
      if (!bytes) {
        res.writeHead(404);
        return res.end();
      }
      return res.end(bytes);
    }
    if (path === "/api/geometry") {
      if (active.scan_asset?.scanVersionId === "s2") await new Promise(resolve => setTimeout(resolve, 200));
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
    }
    if (path.startsWith("/api/alignment")) {
      const request = JSON.parse((await body(req)).toString() || "{}");
      if (path.endsWith("/transform")) {
        if (request.expected.alignmentRevision !== active.alignment.revision) {
          res.writeHead(409, { "Content-Type": "application/json" });
          return res.end(JSON.stringify({detail:"Alignment changed"}));
        }
        active.alignment.matrix = request.matrix;
      }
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
      assert.equal(settings.sampling_mode, "automatic");
      assert.equal(settings.bounds, null, "workspace comparison must include the whole scan");
      assert.equal("max_points" in settings, false);
      const voxel = settings.voxel_mm !== undefined;
      if (voxel) assert.equal(settings.voxel_mm, 15, "explicit voxel mode must submit its selected resolution");
      else assert.equal("voxel_mm" in settings, false, "full-point comparison must not silently enable voxel sampling");
      assert.equal(active.alignment.confirmed, true);
      comparisons++;
      results = {
        id: `run${comparisons}`,
        modelVersionId: active.model_assets.manifest.modelVersionId,
        scanVersionId: "s1",
        sample_count: 3,
        tolerance_mm: 20,
        sampling: {mode: voxel ? "voxel" : "full", source: "original-ply", region_count: 3,
          capacity: 100003, capacity_limited: false, limiting_resource: "memory"},
        points: [
          [1000010, 2000006, 33],
          [1000010.5, 2000006, 33.01],
          [1000011, 2000006, 33.04],
        ],
        distances_mm: [0, 10, 40],
        element_indices: [0, 0, 0],
        suspect: [false, false, true],
      };
      active.active_run = results.id;
      active.runs = [results];
      Object.assign(job, {status: "running", stage: "Measuring triangle distances", kind: "comparison"});
      setTimeout(() => { job.status = "ready"; job.stage = "Ready"; delete job.kind; }, voxel ? 1000 : 12000);
      return json({ job });
    }
    if (path.endsWith("/metadata")) {
      const { points, distances_mm, suspect, element_indices, ...metadata } = results;
      return json(metadata);
    }
    if (path.endsWith("/chunks")) {
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const limit = Number(url.searchParams.get("limit") ?? 100000);
      const end = Math.min(offset + limit, results.sample_count);
      return json({offset, count:end-offset,
        points:results.points.slice(offset,end),
        distances_mm:results.distances_mm.slice(offset,end),
        suspect:results.suspect.slice(offset,end),
        element_indices:results.element_indices.slice(offset,end)});
    }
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
        run_id: results.id,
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
      res.setHeader("Cache-Control", "no-store");
      if (delayConversion) await new Promise(resolve => setTimeout(resolve, 3000));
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
    const nativeDraw = WebGL2RenderingContext.prototype.drawArrays;
    (window as any).__pointDraws = [];
    WebGL2RenderingContext.prototype.drawArrays = function(mode, first, count) {
      if (mode === this.POINTS && !(window as any).__pointDraws.includes(count))
        (window as any).__pointDraws.push(count);
      return nativeDraw.call(this, mode, first, count);
    };
    const Native = window.Worker;
    (window as any).__workers = { created: 0, terminated: 0, live: [] as string[] };
    window.Worker = class extends Native {
      ended = false;
      source: string;
      constructor(url: string | URL, opts?: WorkerOptions) {
        super(url, opts);
        this.source = String(url);
        (window as any).__workers.created++;
        (window as any).__workers.live.push(this.source);
      }
      terminate() {
        if (!this.ended) {
          (window as any).__workers.terminated++;
          const live = (window as any).__workers.live as string[];
          live.splice(live.indexOf(this.source), 1);
          this.ended = true;
        }
        super.terminate();
      }
    };
  });
  await page.goto(`http://127.0.0.1:${(server.address() as any).port}`);
  const projectStatus = page.getByRole("status", {name: "Project status"});
  const projectList = page.getByRole("list", { name: "Projects" });
  const createProject = async (name: string) => {
    await page.getByRole("button", { name: "Create", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Create project" });
    await dialog.getByPlaceholder("Project name").fill(name);
    await dialog.getByRole("button", { name: "Create project" }).click();
    await dialog.waitFor({ state: "detached" });
  };
  await page.getByRole("heading", { name: "Model & site review" }).waitFor();
  assert.equal(await page.title(), "BIMvsCloud · Model review");
  assert.equal(await page.getByRole("banner").count(), 0);
  assert.equal(await page.getByRole("navigation").count(), 0);
  assert.equal(await page.locator("iframe").count(), 0);
  assert.equal(await page.locator("input[type=file]").count(), 2);
  assert.equal(await page.getByPlaceholder("IFC path").count(), 0);
  const distanceMapButton = page.getByRole("toolbar", { name: "Viewer controls" }).getByRole("button", { name: "Distance map" });
  assert.equal(await page.getByRole("group", { name: "Display preset" })
    .evaluate(element => element.nextElementSibling?.getAttribute("aria-label")), "Scan rendering");
  const rendering = page.getByRole("group", {name: "Scan rendering"});
  const pointsButton = rendering.getByRole("button", {name: "Points"});
  const splatsButton = rendering.getByRole("button", {name: "3DGS"});
  assert.equal(await pointsButton.locator("svg circle").count(), 4);
  assert.equal(await splatsButton.locator("svg").count(), 1);
  assert.equal(await rendering.innerText(), "");
  assert.equal(await rendering.evaluate(element => element.nextElementSibling?.getAttribute("aria-label")), "Distance map");
  assert.equal(await pointsButton.isDisabled(), true);
  assert.equal(await splatsButton.isDisabled(), true);
  assert.equal(await page.getByRole("button", {name: "Display", exact: true}).count(), 0);
  assert.equal(await distanceMapButton.locator("svg").count(), 1);
  assert.equal(await distanceMapButton.isDisabled(), true);
  assert.equal(await page.getByRole("region", { name: "Distance map controls" }).count(), 0);
  assert.match(
    await page.locator("body").evaluate((e) => getComputedStyle(e).fontFamily),
    /Poppins/,
  );
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  assert.equal(
    await page.getByRole("button", { name: "Run comparison" }).isDisabled(),
    true,
  );
  await createProject("Browser proof");
  await page
    .getByRole("heading", { name: "Browser proof", exact: true })
    .waitFor();
  assert.equal(
    await projectList.getByRole("button", { name: /^Browser proof/ }).getAttribute("aria-current"),
    "true",
  );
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
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", {name: "Upload model", exact: true}).click();
  await (await chooser).setFiles("tests/fixtures/placed-mm.ifc");
  const models = page.getByRole("region", {name: "Model", exact: true});
  await models.getByRole("button", {name: "placed-mm.ifc Open"}).waitFor();
  await page
    .locator(".viewport[data-ready=true] canvas")
    .waitFor({ timeout: 120000 });
  assert.equal(await page.locator(".viewport canvas").count(), 1);
  assert.equal(await page.getByRole("tree", { name: "IFC spatial hierarchy" }).count(), 0);
  const rightPanel = page.getByRole("complementary", { name: "Review workspace" });
  assert.equal(await rightPanel.getByRole("heading", { name: "Distance map", exact: true }).count(), 0);
  assert.equal(await page.locator(".viewer-stage .heatmap-panel").count(), 0);
  assert.equal(await page.locator(".viewer-column").getByRole("button", { name: "Compare", exact: true }).count(), 0);
  const viewportHeight = async () => (await page.locator(".viewport").boundingBox())!.height;
  await page.setViewportSize({ width: 1280, height: 900 });
  const tallHeight = await viewportHeight();
  await page.setViewportSize({ width: 1280, height: 700 });
  const shortHeight = await viewportHeight();
  assert.ok(Math.abs((tallHeight - shortHeight) - 200) < 2, "viewer should follow desktop screen height");
  const projectPanel = await page.locator(".project-column > .panel").boundingBox();
  assert.ok(projectPanel && Math.abs(projectPanel.y + projectPanel.height - 680) < 2, "project panel should reach the bottom margin");
  const sectionHeights = await page.locator(".project-column > .panel > :is(.project-browser, .upload-card)")
    .evaluateAll(items => items.map(item => item.getBoundingClientRect().height));
  assert.equal(sectionHeights.length, 3);
  assert.ok(Math.max(...sectionHeights) - Math.min(...sectionHeights) < 1, "project, model and point cloud should have equal height");
  const sectionsScrollIndependently = await page.locator(".project-column > .panel > :is(.project-browser, .upload-card)")
    .evaluateAll(items => {
      const sections = items as HTMLElement[];
      const fillers = sections.map(section => {
        const filler = document.createElement("div");
        filler.style.height = "600px";
        section.appendChild(filler);
        return filler;
      });
      const results = sections.map(section => {
        section.scrollTop = section.scrollHeight;
        const independent = section.scrollTop > 0 && sections.every(other => other === section || other.scrollTop === 0);
        section.scrollTop = 0;
        return independent;
      });
      fillers.forEach(filler => filler.remove());
      return results;
    });
  assert.deepEqual(sectionsScrollIndependently, [true, true, true], "each section should scroll independently when its content overflows");
  assert.equal(await page.getByText("Model saved", {exact:true}).count(), 0);
  assert.equal(await page.getByText("Scan saved", {exact:true}).count(), 0);
  assert.equal(await page.getByRole("button", {name:"Reopen project"}).count(), 0);
  await page.setViewportSize({ width: 1280, height: 900 });
  const tallSectionHeights = await page.locator(".project-column > .panel > :is(.project-browser, .upload-card)")
    .evaluateAll(items => items.map(item => item.getBoundingClientRect().height));
  assert.ok(Math.max(...tallSectionHeights) - Math.min(...tallSectionHeights) < 1, "sidebar sections should remain equal on taller screens");
  await page.getByLabel("Upload site scan").setInputFiles({
    name: "proof.ply",
    mimeType: "application/octet-stream",
    buffer: fullScan,
  });
  const clouds = page.getByRole("region", {name: "Point Cloud", exact: true});
  await clouds.getByRole("button", {name: "proof.ply Open"}).waitFor();
  for (const [section, title, description] of [
    [models, "Model", "IFC or Fragments (.frag)"],
    [clouds, "Point Cloud", "Gaussian splat PLY"],
  ] as const) {
    const heading = await section.getByRole("heading", { name: title, exact: true }).boundingBox();
    const label = await section.getByText(description, { exact: true }).boundingBox();
    const upload = await section.getByRole("button", { name: `Upload ${title.toLowerCase()}` }).boundingBox();
    assert.ok(heading && label && upload && label.x >= heading.x + heading.width &&
      label.y < heading.y + heading.height && label.y + label.height <= upload.y,
    `${description} should be beside its heading, above the upload controls`);
  }
  await clouds.getByRole("button", {name: "Delete point clouds"}).click();
  const cloudDialog = page.getByRole("dialog", {name: "Delete point clouds"});
  await cloudDialog.getByRole("checkbox", {name: /proof.ply/}).check();
  assert.equal(await cloudDialog.getByRole("button", {name: "Delete 1 point cloud"}).isEnabled(), true);
  await cloudDialog.getByRole("button", {name: "Cancel"}).click();
  await clouds.getByRole("button", {name: "proof.ply Open"}).waitFor();
  await page.getByRole("button", { name: "Review", exact: true }).click();
  for (const name of ["Review findings", "Selected element"]) {
    assert.equal(await page.getByRole("heading", {name, exact: true}).count(), 0);
  }
  assert.equal(await page.getByText("Traceable by design").count(), 0);
  assert.equal(await page.getByRole("button", { name: "Alignment", exact: true }).count(), 0);
  const scanPanel = page.getByRole("region", {name: "Scan placement"});
  assert.equal(await scanPanel.getByText("Advanced alignment").count(), 0);
  await page.getByRole("button", {name: "Model", exact: true}).click();
  await page.getByRole("button", { name: "Select proof.ply" }).click();
  const scanTools = page.getByRole("group", {name: "Scan placement tools"});
  await scanTools.getByRole("button", {name: "Move scan"}).waitFor();
  assert.equal(await page.getByRole("button", {name: "Model", exact: true}).getAttribute("aria-pressed"), "true", "list selection must preserve the display preset");
  assert.equal(await scanTools.getByRole("button", {name: "Move scan"}).isDisabled(), true, "a hidden scan must not be editable");
  await scanTools.getByText("Show the scan to edit.").waitFor();
  await page.getByRole("button", {name: "Scan", exact: true}).click();
  assert.equal(await scanTools.getByRole("button", {name: "Move scan"}).isEnabled(), true);
  await page.waitForFunction(() => document.querySelector('[aria-label="Scan rendering"] button')?.getAttribute("title") === "100,003 scan points");
  await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('[aria-label="Scan rendering"] button:nth-child(2)')?.disabled);
  assert.equal(await splatsButton.getAttribute("aria-pressed"), "true");
  await page.getByRole("button", {name: "Fit", exact: true}).click();
  await page.evaluate(() => (window as any).__pointDraws = []);
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => (window as any).__pointDraws.includes(100_003)), false, "3DGS must hide the raw point layer");
  await pointsButton.click();
  assert.equal(await pointsButton.getAttribute("aria-pressed"), "true");
  assert.equal(await splatsButton.getAttribute("aria-pressed"), "false");
  await page.waitForFunction(() => (window as any).__pointDraws.includes(100_003));
  assert.match(await page.locator(".viewer-footer").innerText(), /Left drag look \| Right drag pan \| Middle drag orbit/);
  assert.match(await page.locator(".viewer-footer").innerText(), /Q\/E up\/down/);
  const viewportCanvas = page.locator(".viewport canvas");
  await viewportCanvas.focus();
  const beforeNavigation = await viewportCanvas.screenshot();
  await page.keyboard.down("w");
  await page.waitForTimeout(150);
  await page.keyboard.up("w");
  const afterForward = await viewportCanvas.screenshot();
  assert.notDeepEqual(afterForward, beforeNavigation, "W should move the focused 3D camera");
  await page.keyboard.down("e");
  await page.waitForTimeout(150);
  await page.keyboard.up("e");
  const afterVertical = await viewportCanvas.screenshot();
  assert.notDeepEqual(afterVertical, afterForward, "E should move the camera vertically");
  const canvasBounds = await viewportCanvas.boundingBox();
  assert.ok(canvasBounds);
  for (const [button, message] of [
    ["left", "left-drag looking"],
    ["right", "right-drag panning"],
    ["middle", "middle-drag orbiting"],
  ] as const) {
    const beforeDrag = await viewportCanvas.screenshot();
    const x = canvasBounds.x + canvasBounds.width / 2;
    const y = canvasBounds.y + canvasBounds.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down({button});
    await page.mouse.move(x + 45, y + 30, {steps: 6});
    await page.mouse.up({button});
    await page.waitForTimeout(100);
    assert.notDeepEqual(await viewportCanvas.screenshot(), beforeDrag, `${message} should update the view`);
  }
  await splatsButton.click();
  assert.equal(await splatsButton.getAttribute("aria-pressed"), "true");
  await pointsButton.click();
  assert.equal(artifactReads.get("scan"), 1, "point and splat layers must share one artifact download");
  const placementSection = page.getByRole("button", {name: "Section box", exact: true});
  const placementSectionTools = page.getByRole("group", {name: "Section box tools"});
  await placementSection.click();
  await page.getByRole("button", {name: "Select other.ply"}).click();
  await page.waitForFunction(() => document.querySelector('[aria-label="Select other.ply"]')?.getAttribute("aria-pressed") === "true");
  await scanTools.getByRole("button", {name: "Move scan"}).waitFor();
  assert.equal(active.scan_asset.scanVersionId, "s2", "the requested saved scan must open before selection");
  await page.waitForFunction(() => document.querySelector('[aria-label="Scan rendering"] button')?.getAttribute("title") === "7 scan points");
  assert.equal(await placementSection.getAttribute("aria-pressed"), "true");
  assert.equal(await page.getByRole("button", {name: "Scan", exact: true}).getAttribute("aria-pressed"), "true");
  await page.getByRole("button", {name: "Select proof.ply"}).click();
  await page.waitForFunction(() => document.querySelector('[aria-label="Select proof.ply"]')?.getAttribute("aria-pressed") === "true");
  await scanTools.getByRole("button", {name: "Move scan"}).waitFor();
  assert.equal(active.scan_asset.scanVersionId, "s1");
  let workerRequested!: () => void;
  const pendingWorker = new Promise<void>(resolve => { workerRequested = resolve; });
  await page.route("**/scan-points-worker.js", async route => {
    workerRequested();
    await new Promise(resolve => setTimeout(resolve, 800));
    await route.continue().catch(() => {});
  });
  await page.getByRole("button", {name: "Select other.ply"}).click();
  await pendingWorker;
  await page.getByText("Loading full scan points...").waitFor();
  await page.unroute("**/scan-points-worker.js");
  await page.getByRole("button", {name: "Select proof.ply"}).click();
  await page.waitForFunction(() => document.querySelector('[aria-label="Scan rendering"] button')?.getAttribute("title") === "100,003 scan points");
  await page.waitForTimeout(900);
  assert.equal(await pointsButton.getAttribute("title"), "100,003 scan points", "cancelled scan must not replace the current points");
  await page.route("**/api/assets/scan2", route => route.fulfill({status: 500, body: "unavailable"}));
  await page.getByRole("button", {name: "Select other.ply"}).click();
  await page.getByRole("alert").filter({hasText: "Scan points unavailable."}).waitFor();
  await page.unroute("**/api/assets/scan2");
  await page.getByRole("alert").getByRole("button", {name: "Dismiss"}).click();
  assert.notEqual(await splatsButton.getAttribute("title"), "Loading 3DGS...", "failed artifact load must not leave splats loading");
  await page.getByRole("button", {name: "Select proof.ply"}).click();
  await scanTools.getByRole("button", {name: "Move scan"}).waitFor();
  await page.getByRole("button", {name: "Fit", exact: true}).click();
  await scanTools.getByRole("button", { name: "Rotate scan" }).click();
  assert.equal(await scanTools.getByRole("button", { name: "Rotate scan" }).getAttribute("aria-pressed"), "true");
  assert.equal(await scanPanel.getByRole("button", {name: "Move scan"}).count(), 0);
  assert.equal(await placementSection.getAttribute("aria-pressed"), "true");
  assert.equal(await scanTools.count(), 1, "section clipping must not dismiss scan placement");
  assert.equal(await placementSectionTools.getByRole("button", {pressed: true}).count(), 0, "section handles must pause during scan placement");
  const [sectionRect, scanRect] = await Promise.all([placementSectionTools.boundingBox(), scanTools.boundingBox()]);
  assert.ok(sectionRect && scanRect && scanRect.y >= sectionRect.y + sectionRect.height, "tool panels must not overlap");
  await placementSectionTools.getByRole("button", {name: "Move"}).click();
  assert.equal(await scanTools.count(), 0, "choosing a section tool must resume box editing");
  assert.equal(await placementSection.getAttribute("aria-pressed"), "true");
  await page.getByRole("button", { name: "Select proof.ply" }).click();
  await scanTools.getByRole("button", {name: "Move scan"}).waitFor();
  assert.equal(await placementSection.getAttribute("aria-pressed"), "true", "selecting a scan from the list must preserve the section");
  assert.equal(await page.getByRole("button", {name: "Scan", exact: true}).getAttribute("aria-pressed"), "true");
  await placementSection.click();
  await page.getByRole("button", { name: "Lock proof.ply placement" }).click();
  await page.getByRole("button", { name: "Unlock proof.ply placement" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Move scan" }).count(), 0);
  await projectStatus.filter({hasText: /^Ready$/}).waitFor();
  await page.getByRole("button", { name: "Select proof.ply" }).click();
  await scanTools.getByText("Unlock the scan to edit.").waitFor();
  assert.equal(await scanTools.getByRole("button", {name: "Move scan"}).isDisabled(), true);
  assert.equal(await scanTools.getByRole("button", {name: "Rotate scan"}).isDisabled(), true);
  await page.getByRole("button", {name: "Overlay", exact: true}).click();
  await page.getByRole("button", {name: "Fit", exact: true}).click();
  fullScanC2M = false;
  await page.reload();
  await page.locator(".viewport[data-ready=true] canvas").waitFor({timeout: 120000});
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await page.getByText("Restart the application service to enable full-point C2M comparison.").waitFor();
  assert.equal(await page.getByRole("button", {name: "Run comparison"}).isDisabled(), true);
  fullScanC2M = true;
  await page.reload();
  await page.locator(".viewport[data-ready=true] canvas").waitFor({timeout: 120000});
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  for (const name of ["Review findings", "Selected element"]) {
    assert.equal(await page.getByRole("heading", {name, exact: true}).count(), 0);
  }
  assert.equal(await page.getByLabel("Point cap").count(), 0);
  assert.equal(await page.getByLabel("Use voxel subsampling").count(), 0);
  assert.equal(await page.getByLabel("Voxel size (mm)").count(), 0);
  assert.equal(await page.getByText(/Measurement engine:/).count(), 0);
  assert.equal(await page.getByText("Measurement details").count(), 0);
  assert.equal(await page.getByLabel("Limit measurement region").count(), 0);
  assert.equal(await page.getByLabel("Comparison tolerance (mm)").count(), 0);
  const samplingMode = page.getByLabel("Scan sampling");
  assert.equal(await samplingMode.inputValue(), "full", "full resolution must remain the default");
  await page.getByRole("button", { name: "Run comparison" }).click();
  const progress = page.getByRole("status", {name: "Comparison progress"});
  await progress.filter({hasText: "Measuring triangle distances"}).waitFor();
  assert.equal(await projectStatus.innerText(), "Comparing");
  assert.equal(await page.getByRole("button", {name: "Run comparison"}).isDisabled(), true);
  assert.equal(await progress.evaluate(element => element.previousElementSibling?.textContent?.trim()), "Run comparison");
  await page.reload();
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await progress.filter({hasText: "Measuring triangle distances"}).waitFor();
  assert.equal(await projectStatus.innerText(), "Comparing");
  await projectStatus.filter({hasText: /^Ready$/}).waitFor();
  assert.equal(await progress.count(), 0);
  await page.getByText(/Last comparison: 3 measured from 3 valid points/).waitFor();
  await page.getByText(/All eligible points were included/).waitFor();
  await samplingMode.selectOption("voxel");
  assert.equal(await page.getByLabel("Comparison voxel size (mm)").inputValue(), "15");
  await page.getByRole("button", {name: "Run comparison"}).click();
  await progress.filter({hasText: "Measuring triangle distances"}).waitFor();
  await projectStatus.filter({hasText: /^Ready$/}).waitFor();
  assert.equal(comparisons, 2, "explicit voxel sampling must submit a separate comparison");
  await page.getByText(/All occupied voxels at the selected size were included/).waitFor();
  results.tolerance_mm = 1000;
  await page.reload();
  await page.locator(".viewport[data-ready=true] canvas").waitFor({timeout: 120000});
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  assert.equal(await page.getByRole("region", {name: "Distance map controls"}).count(), 0);
  assert.equal(await page.getByLabel("Minimum colour range (mm)").inputValue(), "0");
  assert.equal(await page.getByLabel("Maximum colour range (mm)").inputValue(), "80");
  assert.deepEqual(await page.locator(".distance-scale-labels span").allTextContents(), ["0", "20 mm", "40 mm", "≥ 80 mm"]);
  await page.getByRole("button", { name: "Review", exact: true }).click();
  assert.equal(comparisons, 2);
  const before = active.active_run;
  const measured=JSON.stringify(results);
  active.findings.push({id: "f1", run_id: before, sample_index: 2, state: "confirmed", notes: "Existing review"});
  const scale = page.getByRole('img', {name: /Unsigned distance scale/});
  await scale.waitFor();
  await distanceMapButton.click();
  assert.equal(await scale.count(), 0);
  await distanceMapButton.click();
  await scale.waitFor();
  assert.equal(await pointsButton.getAttribute("aria-pressed"), "true");
  await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('[aria-label="Scan rendering"] button:nth-child(2)')?.disabled);
  await splatsButton.click();
  assert.equal(await distanceMapButton.getAttribute("aria-pressed"), "false", "3DGS must not be hidden by the scan heatmap");
  assert.equal(await splatsButton.getAttribute("aria-pressed"), "true");
  assert.equal(await scale.count(), 0);
  await distanceMapButton.click();
  await scale.waitFor();
  assert.equal(await pointsButton.getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator('.viewer-stage .heatmap-panel').count(), 0, 'No floating distance window should remain');
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  assert.equal(await page.getByLabel('Enable distance map').count(), 0);
  await mkdir("output/playwright", { recursive: true });
  await rightPanel.screenshot({path: "output/playwright/workspace-compare-desktop.png"});
  await page.getByLabel('Maximum colour range (mm)').fill('40');
  await scale.waitFor();
  assert.deepEqual(await scale.locator('.distance-scale-labels span').allTextContents(), ['0', '10 mm', '20 mm', '≥ 40 mm']);
  await page.getByLabel('Minimum colour range (mm)').fill('10');
  assert.deepEqual(await scale.locator('.distance-scale-labels span').allTextContents(), ['10', '17.5 mm', '25 mm', '≥ 40 mm']);
  await page.getByLabel('Minimum colour range (mm)').fill('40');
  await page.getByText(/distance map is hidden until the range is valid/i).waitFor();
  assert.equal(await scale.count(), 0);
  await page.getByLabel('Minimum colour range (mm)').fill('0');
  await scale.waitFor();
  const ticks=await scale.locator('.distance-scale-labels').evaluate(element=>{
    const box=element.getBoundingClientRect();
    return Array.from(element.children).map(child=>{const tick=child.getBoundingClientRect();return (tick.left+tick.width/2-box.left)/box.width;});
  });
  assert.ok(Math.abs(ticks[1]-.25)<.01&&Math.abs(ticks[2]-.5)<.01,'Scale labels do not align with colour thresholds');
  const gradient = await scale.locator('.distance-scale-ramp').evaluate(element => getComputedStyle(element).backgroundImage);
  assert.match(gradient, /rgb\(5, 97, 69\).*rgb\(15, 186, 128\) 25%.*rgb\(250, 204, 20\) 50%.*rgb\(240, 51, 56\)/);
  const [scaleBox, viewerBox] = await Promise.all([scale.boundingBox(), page.locator('.viewer-stage').boundingBox()]);
  assert.ok(scaleBox && viewerBox && Math.abs(scaleBox.y - viewerBox.y - 12) < 1 &&
    Math.abs(viewerBox.x + viewerBox.width - scaleBox.x - scaleBox.width - 12) < 1, 'Scale should overlay the top-right of the viewer');
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await scale.waitFor();
  assert.equal(await distanceMapButton.getAttribute('aria-pressed'), 'true');
  await page.getByRole('button',{name:'Scan',exact:true}).click();
  await page.waitForTimeout(100);
  const canvasPixels=async()=>page.evaluate(async(base64)=>{
    const image=new Image();image.src='data:image/png;base64,'+base64;await image.decode();
    const c=document.createElement('canvas');c.width=image.width;c.height=image.height;const ctx=c.getContext('2d')!;ctx.drawImage(image,0,0);
    // Sample the canvas interior, excluding the rounded corners and floating toolbar.
    const pixels=ctx.getImageData(12,12,c.width-24,Math.floor(c.height*.8)-12).data;
    let heat=0,foreground=0;
    for(let i=0;i<pixels.length;i+=4){
      if(pixels[i+1]>100&&pixels[i+1]>pixels[i+2]*1.1)heat++;
      if(pixels[i]!==pixels[0]||pixels[i+1]!==pixels[1]||pixels[i+2]!==pixels[2])foreground++;
    }
    return {heat,foreground};
  },(await page.locator('.viewport canvas').screenshot()).toString('base64'));
  const modelEye=models.getByRole('button',{name:'Visibility of placed-mm.ifc'});
  const cloudEye=clouds.getByRole('button',{name:'Visibility of proof.ply'});
  assert.equal(await modelEye.getAttribute('aria-pressed'),'false');
  assert.ok((await canvasPixels()).heat>0,'Scan display must contain green/yellow heat points');
  await cloudEye.focus();
  await cloudEye.press('Space');
  assert.equal(await scale.count(), 0, 'A hidden scan must not display its scale');
  assert.equal(await cloudEye.getAttribute('aria-pressed'),'false');
  assert.equal(await page.getByRole('group',{name:'Display preset'}).getByRole('button',{pressed:true}).count(),0);
  const hidden=await canvasPixels();
  assert.equal(hidden.heat,0,'Hidden cloud must hide measured points too');
  assert.equal(hidden.foreground,0,'Both eyes off must leave the canvas interior empty');
  await modelEye.click();
  assert.equal(await page.getByRole('button',{name:'Model',exact:true}).getAttribute('aria-pressed'),'true');
  let restored=await canvasPixels();
  const until=Date.now()+5000;
  while (restored.foreground<=hidden.foreground+100 && Date.now()<until) restored=await canvasPixels();
  assert.ok(restored.foreground>hidden.foreground+100,`Model eye must restore actual geometry: ${JSON.stringify({hidden,restored})}`);
  await cloudEye.click();
  assert.equal(await page.getByRole('button',{name:'Overlay',exact:true}).getAttribute('aria-pressed'),'true');
  assert.equal(active.active_run,before);
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await page.getByLabel('Maximum colour range (mm)').fill('160');
  assert.deepEqual(await scale.locator('.distance-scale-labels span').allTextContents(), ['0', '40 mm', '80 mm', '≥ 160 mm']);
  await distanceMapButton.click();
  assert.equal(await scale.count(), 0, 'Disabling the distance map must remove the scale');
  assert.equal(active.active_run,before);
  assert.equal(JSON.stringify(results),measured);
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await page.getByRole("button", { name: "Model", exact: true }).click();
  const categoryButton = page.getByRole("button", {name: "Category colours"});
  await categoryButton.click();
  assert.equal(await categoryButton.getAttribute("aria-pressed"), "true");
  await page.getByRole("button", { name: "Views", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Top", exact: true }).click();
  const section = page.getByRole("button", { name: "Section box", exact: true });
  const settings = page.getByRole("group", { name: "Section box tools" });
  await section.click();
  assert.equal(await section.getAttribute("aria-pressed"), "true");
  assert.deepEqual(await settings.getByRole("button").allTextContents(), ["Resize", "Rotate", "Move"]);
  await settings.getByRole("button", {name: "Move"}).click();
  assert.equal(await settings.getByRole("button", {name: "Move"}).getAttribute("aria-pressed"), "true");
  for (const name of ["Rotate", "Move"]) {
    await settings.getByRole("button", {name}).click();
    assert.equal(await settings.getByRole("button", {pressed:true}).innerText(), name);
  }
  await section.click();
  assert.equal(await settings.count(), 0);
  await section.click();
  assert.equal(await settings.getByRole("button", {pressed:true}).innerText(), "Move");
  await section.click();
  assert.equal(await section.getAttribute("aria-pressed"), "false");
  assert.equal(await settings.count(), 0);
  await page.getByRole("button", { name: "Show all", exact: true }).click();
  await page.getByRole("button", { name: "Overlay", exact: true }).click();
  assert.equal(active.active_run, before);
  assert.equal(results.sample_count, 3);
  const conversions = conversionRequests;
  await page.reload();
  await page
    .locator(".viewport[data-ready=true] canvas")
    .waitFor({ timeout: 120000 });
  await page.getByRole("button", { name: "Review", exact: true }).click();
  assert.equal(active.findings[0].notes, "Existing review", "removing panels must not remove saved findings");
  assert.equal(active.active_run, before, "reopen must preserve the active comparison");
  for (const name of ["Review findings", "Selected element"]) {
    assert.equal(await page.getByRole("heading", {name, exact: true}).count(), 0);
  }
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
  await mkdir("output/playwright", { recursive: true });
  await page.screenshot({
    path: "output/playwright/workspace-desktop.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await scale.waitFor();
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await page.getByRole("region", { name: "Comparison settings" }).waitFor();
  assert.equal(await page.getByRole("region", { name: "Distance map controls" }).count(), 0);
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    true,
    "mobile workspace overflow",
  );
  assert.equal(await page.locator('.viewer-stage .heatmap-panel').count(), 0);
  await page.screenshot({path: "output/playwright/workspace-compare-mobile.png", fullPage: true});
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await page.screenshot({
    path: "output/playwright/workspace-mobile.png",
    fullPage: true,
  });
  for (const name of ["Review findings", "Selected element"]) {
    assert.equal(await page.getByRole("heading", {name, exact: true}).count(), 0);
  }
  await page.getByRole('button',{name:'Unlock proof.ply placement'}).click();
  await page.getByRole('button',{name:'Lock proof.ply placement'}).waitFor();
  await projectStatus.filter({hasText: /^Ready$/}).waitFor();
  assert.equal(active.findings[0].notes,'Existing review');
  await page.keyboard.press('Tab');await page.keyboard.press('f');
  // Replacement cancels the conversion before publication, and rapid open only renders the final project.
  await page.setViewportSize({ width: 1500, height: 1000 });
  delayConversion = true;
  await page
    .getByLabel("Upload IFC model")
    .setInputFiles("tests/fixtures/placed-mm.ifc");
  await page.getByRole("button", { name: "Cancel upload" }).click();
  await projectStatus.filter({hasText: /cancelled/i}).waitFor();
  delayConversion = false;
  await createProject("Second project");
  await page
    .getByRole("heading", { name: "Second project", exact: true })
    .waitFor()
    .catch(async (e) => {
      console.log("DEBUG", active, await page.locator("body").innerText());
      throw e;
    });
  await page.locator(".viewport canvas").waitFor({ state: "detached" });
  await projectList.getByRole("button", { name: /^Browser proof/ }).click();
  await projectList.getByRole("button", { name: /^Second project/ }).click();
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
    return w.live.every((source: string) => source.startsWith("blob:"));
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
      onScanTransform(callback: unknown) {
        (window as any).scanEvent = callback;
        return () => { delete (window as any).scanEvent; };
      },
      setScanTool() {},
      selectScan() {},
      selectScanFromList() {},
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
  await harness.waitForFunction(() => typeof (window as any).scanEvent === "function");
  await harness.evaluate(() => (window as any).scanEvent({type:"start"}));
  const startingRevision = active.alignment.revision;
  active.alignment.revision++;
  await harness.evaluate(() => (window as any).scanEvent({type:"commit",matrix:[
    1,0,0,0, 0,1,0,0, 0,0,1,0, 12,3,4,1
  ]}));
  await harness.waitForFunction(() => (window as any).workspace.error.includes("Alignment changed"));
  assert.equal(active.alignment.revision, startingRevision + 1, "stale drag must not overwrite the current alignment");
  await harness.evaluate(() => (window as any).scanEvent({type:"start"}));
  await harness.evaluate(() => (window as any).scanEvent({type:"commit",matrix:[
    1,0,0,0, 0,1,0,0, 0,0,1,0, 12,3,4,1
  ]}));
  await harness.waitForFunction(() => (window as any).workspace.state?.project?.alignment.matrix[0][3] === 12);
  assert.equal(active.alignment.confirmed, false);
  assert.equal(active.active_run, null);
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
  // Deleting ticked projects, including the open one, removes them together and closes the open project.
  await page.reload();
  await page.getByRole("heading", { name: "Second project", exact: true }).waitFor();
  assert.equal(await projectList.getByRole("button").count(), 3);
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  const deleteDialog = page.getByRole("dialog", { name: "Delete projects" });
  assert.equal(await deleteDialog.getByRole("button", { name: /^Delete/ }).isDisabled(), true);
  await deleteDialog.getByRole("button", { name: "Cancel" }).click();
  await deleteDialog.waitFor({ state: "detached" });
  assert.equal(projects.length, 3);
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await deleteDialog.getByRole("checkbox", { name: /Second project/ }).check();
  await deleteDialog.getByRole("checkbox", { name: /Delayed creation/ }).check();
  await deleteDialog.getByRole("button", { name: "Delete 2 projects" }).click();
  await deleteDialog.waitFor({ state: "detached" });
  assert.deepEqual(projects.map((p) => p.id), ["p1"]);
  assert.equal(active, null);
  await page.getByRole("heading", { name: "Model & site review" }).waitFor();
  assert.equal(await projectList.getByRole("button").count(), 1);
  assert.equal(await page.getByLabel("Upload IFC model").isDisabled(), true);
  await projectStatus.filter({ hasText: /^Ready$/ }).waitFor();
  assert.deepEqual(errors, []);
  console.log(
    "PASS native production CSP workspace: upload/conversion, alignment gate, comparison, display controls, reopen, cancellation, worker failure, rapid switch, responsive layout",
  );
} finally {
  await browser.close();
  await new Promise<void>((r) => server.close(() => r()));
}
