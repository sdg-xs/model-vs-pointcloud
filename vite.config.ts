import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { build } from "esbuild";
import { placementPrecisionPlugin } from "./web/src/model/build-precision-patch.mjs";
import { readFile } from "node:fs/promises";
const assets: Record<string, string> = {
  "/fragments-worker.mjs":
    "node_modules/@thatopen/fragments/dist/Worker/worker.mjs",
  "/wasm/web-ifc.wasm": "node_modules/web-ifc/web-ifc.wasm",
};
export default defineConfig({
  root: "web",
  publicDir: "../frontend/assets",
  plugins: [
    tailwindcss(),
    {
      name: "model-runtime-assets",
      async generateBundle() {
        for (const [url, path] of Object.entries(assets))
          this.emitFile({
            type: "asset",
            fileName: url.slice(1),
            source: await readFile(path),
          });
        const result = await build({
          entryPoints: ["web/src/model/import-worker.ts"],
          plugins: [placementPrecisionPlugin()],
          bundle: true,
          format: "esm",
          write: false,
          target: "es2022",
        });
        this.emitFile({
          type: "asset",
          fileName: "model-import-worker.js",
          source: result.outputFiles[0].contents,
        });
        const heatmap=await build({entryPoints:['web/src/heatmap/support-worker.ts'],bundle:true,format:'esm',write:false,target:'es2022'});
        this.emitFile({type:'asset',fileName:'heatmap-worker.js',source:heatmap.outputFiles[0].contents});
        const scanPoints = await build({entryPoints:['web/src/model/scan-points-worker.ts'],bundle:true,format:'esm',write:false,target:'es2022'});
        this.emitFile({type:'asset',fileName:'scan-points-worker.js',source:scanPoints.outputFiles[0].contents});
      },
      configureServer(server) {
        server.middlewares.use(async (req, res, next) => {
          const url = req.url?.split("?")[0] ?? "";
          try {
            if (url === '/scan-points-worker.js') {
              const result=await build({entryPoints:['web/src/model/scan-points-worker.ts'],bundle:true,format:'esm',write:false,target:'es2022'});
              res.setHeader('Content-Type','application/javascript');res.end(result.outputFiles[0].contents);
            } else if (url === '/heatmap-worker.js') {
              const result=await build({entryPoints:['web/src/heatmap/support-worker.ts'],bundle:true,format:'esm',write:false,target:'es2022'});
              res.setHeader('Content-Type','application/javascript');res.end(result.outputFiles[0].contents);
            } else if (url === "/model-import-worker.js") {
              const result = await build({
                entryPoints: ["web/src/model/import-worker.ts"],
                plugins: [placementPrecisionPlugin()],
                bundle: true,
                format: "esm",
                write: false,
                target: "es2022",
              });
              res.setHeader("Content-Type", "application/javascript");
              res.end(result.outputFiles[0].contents);
            } else if (assets[url]) {
              res.setHeader(
                "Content-Type",
                url.endsWith(".wasm")
                  ? "application/wasm"
                  : url.endsWith(".mjs")
                    ? "application/javascript"
                    : "font/woff2",
              );
              res.end(await readFile(assets[url]));
            } else next();
          } catch (e) {
            next(e);
          }
        });
      },
    },
  ],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8765",
        changeOrigin: true,
        bypass(request) {
          // Rewrite before proxying: http-proxy skips proxyReq for Expect:100-continue.
          if (
            ["http://127.0.0.1:5173", "http://localhost:5173"].includes(
              String(request.headers.origin),
            )
          ) request.headers.origin = "http://127.0.0.1:8765";
        },
        configure(proxy) {
          // Registered before Vite's generic 500 handler so the browser can tell an outage from a server error.
          proxy.on("error", (_error, _request, response) => {
            if (!("writeHead" in response) || response.headersSent || response.writableEnded) return;
            response.writeHead(503, {"Content-Type": "application/json", "X-Service-Unreachable": "1"});
            response.end(JSON.stringify({detail: "The application service could not be reached"}));
          });
        },
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    chunkSizeWarningLimit: 2000,
  },
});
