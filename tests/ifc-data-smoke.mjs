import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chromium } from "playwright";
import { build } from "esbuild";

const source = "workshop-scan-bim-viewer/workshop.ifc";
const before = createHash("sha256").update(await readFile(source)).digest("hex");
const python = spawnSync(".venv/Scripts/python.exe", ["-c", `import json,ifcopenshell; from hemyrso.geometry import load_ifc; f=ifcopenshell.open('${source}'); e=f.by_type('IfcSlab')[0]; m=load_ifc('${source}'); assert any(x['guid']==e.GlobalId for x in m['elements']); print(json.dumps(dict(guid=e.GlobalId,name=e.Name,type=e.is_a(),expressID=e.id())))`], {encoding:"utf8"});
assert.equal(python.status, 0, python.stderr);
const expected = JSON.parse(python.stdout);
const viewerBundle = (await build({entryPoints:["frontend/viewer.js"],bundle:true,write:false,format:"esm",platform:"browser",target:"es2022"})).outputFiles[0].contents;
const requests = [];
const csp = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'";
const server = createServer(async (req,res) => {
  try {
    requests.push(req.url);
    res.setHeader("Content-Security-Policy",csp);
    if (req.url === "/api/ifc") { res.setHeader("X-Hemyrso-Project","fixture"); res.end(await readFile(source)); return; }
    if (req.url === "/") { res.setHeader("Content-Type","text/html"); res.end('<!doctype html><title>Local IFC verification</title>'); return; }
    if (req.url === "/viewer-test.js") {res.setHeader("Content-Type","application/javascript");res.end(viewerBundle);return;}
    if (!["/ifc-worker.js","/web-ifc.wasm"].includes(req.url)) { res.writeHead(404);res.end();return; }
    res.setHeader("Content-Type", req.url.endsWith(".wasm") ? "application/wasm" : "application/javascript");
    res.end(await readFile(`frontend/dist${req.url}`));
  } catch(error) {res.writeHead(500);res.end(error.message);}
});
await new Promise((resolve)=>server.listen(0,"127.0.0.1",resolve));
const browser = await chromium.launch({executablePath:process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",headless:true,args:["--use-angle=swiftshader","--enable-webgl"]});
try {
  const page = await browser.newPage();
  const remote = [], errors = [];
  page.on("request",request=>{if(new URL(request.url()).hostname!=="127.0.0.1")remote.push(request.url());});
  page.on("pageerror",error=>errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const actual = await page.evaluate(async (expected) => {
    const worker = new Worker("/ifc-worker.js",{type:"module"});
    const ask = (data) => new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error("IFC worker timed out")),30000);
      worker.onerror=event=>{clearTimeout(timer);reject(Error(event.message));};
      worker.onmessage=({data})=>{clearTimeout(timer);data.error?reject(Error(data.error)):resolve(data);};
      worker.postMessage(data);
    });
    try {
      const loaded=await ask({type:"load",token:1,project:"fixture"});
      const selected=await ask({type:"properties",token:2,guid:expected.guid});
      let container;
      function visit(node) {if (!container && node.GlobalId?.value && node.type !== "IFCSLAB") container=node; node.children.forEach(visit);}
      visit(loaded.value);
      const spatial=await ask({type:"properties",token:3,guid:container.GlobalId.value});
      const absent=await new Promise(resolve=>{worker.onmessage=({data})=>resolve(data);worker.postMessage({type:"properties",token:4,guid:"absent-guid"});});
      await ask({type:"dispose",token:5});
      return {selected,spatial,absent,treeType:loaded.value.type,containerGuid:container.GlobalId.value};
    } finally {worker.terminate();}
  }, expected);
  assert.equal(actual.selected.value.guid, expected.guid);
  assert.equal(actual.selected.value.attributes.Name.value,expected.name);
  assert.equal(actual.selected.value.attributes.expressID,expected.expressID);
  assert.equal(actual.spatial.value.guid,actual.containerGuid);
  assert.match(actual.absent.error,/absent/);
  for (const key of ["propertySets","typePropertySets","materials","typeMaterials","types"]) assert.ok(Array.isArray(actual.selected.value[key]));
  await page.evaluate(async () => {
    const {createViewer}=await import("/viewer-test.js");
    const host=document.createElement("div");host.style.cssText="width:600px;height:500px";
    host.innerHTML='<div id="viewer-empty"></div>';document.body.append(host);
    window.viewerPicks=[];
    window.testViewer=createViewer(host,pick=>window.viewerPicks.push(pick));
    const faces=[[0,1,2],[0,2,3],[4,5,6],[4,6,7]];
    testViewer.load({model:{vertices:[[-2,-2,2],[2,-2,2],[2,2,2],[-2,2,2],[-2,-2,0],[2,-2,0],[2,2,0],[-2,2,0]],faces,triangle_elements:[0,0,1,1],elements:[{guid:"UPPER",type:"IfcRoof"},{guid:"LOWER",type:"IfcSlab"}],bounds:[[-2,-2,0],[2,2,2]]},scan:{points:[[0,0,2]]},alignment:{matrix:[[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]]}});
    testViewer.visibility(true,false,false);testViewer.preset("top");
  });
  await page.waitForTimeout(150);
  const canvas=page.locator("canvas"), rect=await canvas.boundingBox();
  const pick=async()=>{await page.mouse.click(rect.x+rect.width/2,rect.y+rect.height/2);return page.evaluate(()=>window.viewerPicks.at(-1));};
  assert.equal((await pick()).element.guid,"UPPER");
  await page.evaluate(()=>testViewer.setClip(1));
  assert.equal((await pick()).element.guid,"LOWER","upper clipped surface cannot capture picks");
  await page.evaluate(()=>{testViewer.setClip(null);testViewer.isolateGuid("LOWER");});
  assert.equal((await pick()).element.guid,"LOWER","isolated mesh must retain original triangle identity");
  await page.evaluate(()=>{testViewer.isolateGuid(null);testViewer.categoryColors(false);});
  assert.equal((await pick()).element.guid,"UPPER");
  console.log("PASS: actual Three.js clip-aware picking and original GUID triangle mapping after isolation/show-all.");
  assert.ok(requests.includes("/web-ifc.wasm"));
  assert.deepEqual(remote,[]);assert.deepEqual(errors,[]);
  assert.equal(createHash("sha256").update(await readFile(source)).digest("hex"),before);
  console.log(`PASS: actual local web-ifc ${JSON.parse(await readFile("node_modules/web-ifc/package.json","utf8")).version} worker/WASM, Python-mapped ${expected.type} ${expected.guid}, spatial container ${actual.containerGuid}, property helpers, missing GUID, source SHA256 ${before}`);
} finally {await browser.close();await new Promise(resolve=>server.close(resolve));}
