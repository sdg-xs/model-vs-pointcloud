import { build } from "esbuild";
import { mkdir, copyFile, cp } from "node:fs/promises";
await mkdir("frontend/dist", { recursive: true });
await build({
  entryPoints: ["frontend/app.js"],
  bundle: true,
  minify: true,
  sourcemap: true,
  outfile: "frontend/dist/app.js",
  target: "es2022",
});
await build({
  entryPoints: ["frontend/ifc-worker.js"], bundle: true, minify: true,
  outfile: "frontend/dist/ifc-worker.js", format: "esm", platform: "browser", target: "es2022",
});
await copyFile("node_modules/web-ifc/web-ifc.wasm", "frontend/dist/web-ifc.wasm");
await copyFile("frontend/index.html", "frontend/dist/index.html");
await copyFile("frontend/style.css", "frontend/dist/style.css");
await cp("frontend/assets", "frontend/dist/assets", { recursive: true });
console.log("Built local viewer, styles and fonts in frontend/dist");
