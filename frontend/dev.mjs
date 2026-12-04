import { spawn, spawnSync } from "node:child_process";
import { existsSync, statSync, watch } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const python = join(root, ".venv", "Scripts", "python.exe");
const vendor = join(root, "native", "cc-distance", "vendor");
const nativeBuild = join(root, "native", "cc-distance", "build");
const revision = "38bd1542efa51db7e1afd93c61102a86210e2f1c";

async function run(command, args, options = {}) {
  const child = spawn(command, args, { cwd: root, stdio: "inherit", ...options });
  return new Promise((resolvePromise, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) =>
      code === 0 ? resolvePromise() : reject(new Error(`${command} failed (${signal || code})`)));
  });
}

async function requireFreePort(port) {
  const server = createServer();
  await new Promise((resolvePromise, reject) => {
    server.once("error", error => reject(new Error(
      `Port ${port} is unavailable. Stop the application already using it and retry.`, { cause: error })));
    server.listen(port, "127.0.0.1", resolvePromise);
  });
  await new Promise((resolvePromise, reject) => server.close(error => error ? reject(error) : resolvePromise()));
}

async function preparePython() {
  if (!existsSync(python)) {
    console.log("Creating the Python 3.11 environment...");
    await run("py", ["-3.11", "-m", "venv", ".venv"]);
  }
  const check = spawnSync(python, ["-c", "import fastapi, uvicorn, numpy, trimesh, rtree, multipart, ifcopenshell"], { cwd: root });
  if (check.error) throw check.error;
  if (check.status !== 0) {
    console.log("Installing Python dependencies from requirements.txt...");
    await run(python, ["-m", "pip", "install", "-r", "requirements.txt"]);
  }
}

async function prepareFrontend() {
  if (existsSync(join(root, "node_modules", "vite", "bin", "vite.js"))) return;
  if (!process.env.npm_execpath) throw new Error("npm is required to install frontend dependencies.");
  console.log("Installing frontend dependencies from package-lock.json...");
  await run(process.execPath, [process.env.npm_execpath, "ci"]);
}

async function prepareWorker() {
  const configured = process.env.HEMYRSO_C2M_WORKER;
  if (configured) {
    if (!existsSync(resolve(root, configured))) throw new Error(`Configured C2M worker does not exist: ${configured}`);
    return;
  }
  const executable = join(nativeBuild, "hemyrso-cc-distance.exe");
  const library = join(nativeBuild, "CCCoreLib.dll");
  const sources = [join(root, "native", "cc-distance", "CMakeLists.txt"),
    join(root, "native", "cc-distance", "main.cpp")];
  if (existsSync(executable) && existsSync(library) &&
      sources.every(source => statSync(source).mtimeMs <= statSync(executable).mtimeMs))
    return;

  const vswhere = join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
    "Microsoft Visual Studio", "Installer", "vswhere.exe");
  if (!existsSync(vswhere)) throw new Error("Building the C2M worker requires Visual Studio C++ Build Tools, CMake and Git. See README.");
  const vs = spawnSync(vswhere, ["-latest", "-products", "*", "-requires",
    "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"], { encoding: "utf8" });
  if (vs.error || vs.status !== 0 || !vs.stdout.trim())
    throw new Error("Visual Studio C++ Build Tools were not found. See README.");
  const installation = vs.stdout.trim();
  const vcvars = join(installation, "VC", "Auxiliary", "Build", "vcvars64.bat");
  const bundledCmake = join(installation, "Common7", "IDE", "CommonExtensions", "Microsoft", "CMake", "CMake", "bin", "cmake.exe");
  const cmake = spawnSync("cmake", ["--version"], { stdio: "ignore" }).status === 0 ? "cmake" : bundledCmake;
  if (!existsSync(vcvars) || (cmake !== "cmake" && !existsSync(cmake)))
    throw new Error("CMake or the x64 Visual C++ build environment was not found. See README.");
  const git = spawnSync("git", ["--version"], { stdio: "ignore" });
  if (git.error || git.status !== 0) throw new Error("Git is required to build the C2M worker. See README.");

  if (!existsSync(join(vendor, ".git"))) {
    if (existsSync(vendor)) throw new Error(`The C2M vendor directory already exists but is not a Git checkout: ${vendor}`);
    console.log("Downloading the pinned CCCoreLib source...");
    await run("git", ["clone", "--no-checkout", "https://github.com/CloudCompare/CCCoreLib.git", vendor]);
    await run("git", ["-C", vendor, "checkout", "--detach", revision]);
    await run("git", ["-C", vendor, "submodule", "update", "--init", "--recursive"]);
  }
  console.log("Building the C2M worker...");
  const configure = `"${cmake}" -S "${join(root, "native", "cc-distance")}" -B "${nativeBuild}" -G "NMake Makefiles" -DCMAKE_BUILD_TYPE=Release "-DCCCORELIB_SOURCE_DIR=${vendor}"`;
  const build = `"${cmake}" --build "${nativeBuild}"`;
  await run(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c",
    `"call "${vcvars}" >nul && ${configure} && ${build}"`], { windowsVerbatimArguments: true });
  if (!existsSync(join(nativeBuild, "hemyrso-cc-distance.exe")) ||
      !existsSync(join(nativeBuild, "CCCoreLib.dll")))
    throw new Error("The C2M build completed without the worker executable and library.");
}

// Rebuilds the native worker when its sources change; each comparison starts a fresh worker process.
function watchWorker() {
  if (process.env.HEMYRSO_C2M_WORKER) return null;
  let timer, building = false, pending = false;
  const rebuild = async () => {
    if (building) { pending = true; return; }
    building = true;
    try {
      await prepareWorker();
    } catch (error) {
      console.error(`C2M worker rebuild failed: ${error.message}`);
    } finally {
      building = false;
      if (pending) { pending = false; void rebuild(); }
    }
  };
  return watch(join(root, "native", "cc-distance"), (_event, file) => {
    if (file !== "main.cpp" && file !== "CMakeLists.txt") return;
    clearTimeout(timer);
    timer = setTimeout(rebuild, 300);
  });
}

function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  // The venv python.exe launches the real interpreter as a child, so stop the whole tree.
  const result = spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  if (result.status !== 0) child.kill();
}

async function waitForApi(child) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error("The local API stopped before becoming ready.");
    try {
      const response = await fetch("http://127.0.0.1:8765/api/state", { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch (error) {
      if (!(error instanceof TypeError) && error?.name !== "TimeoutError") throw error;
    }
    await new Promise(resolvePromise => setTimeout(resolvePromise, 100));
  }
  throw new Error("The local API did not become ready on port 8765.");
}

async function main() {
  if (process.platform !== "win32") throw new Error("The development launcher currently supports Windows only.");
  await requireFreePort(8765);
  await requireFreePort(5173);
  await prepareFrontend();
  await preparePython();
  await prepareWorker();

  const startApi = () => spawn(python, ["-m", "uvicorn", "hemyrso.app:app", "--host", "127.0.0.1", "--port", "8765"],
    { cwd: root, stdio: "inherit" });
  let api = startApi();
  let apiReady = false;
  let restarting = Promise.resolve();
  let vite;
  let stopping = false;
  let backendWatcher;
  const workerWatcher = watchWorker();
  const stop = () => {
    if (stopping) return;
    stopping = true;
    workerWatcher?.close();
    backendWatcher?.close();
    if (vite && vite.exitCode === null && vite.signalCode === null) vite.kill();
    killTree(api);
  };
  const watchApi = child => {
    child.once("error", error => { console.error(`API failed: ${error.message}`); if (!apiReady) { process.exitCode = 1; stop(); } });
    child.once("exit", (code, signal) => {
      if (stopping || child !== api || child.restarting) return;
      if (!apiReady) { console.error(`API stopped unexpectedly (${signal || code}).`); process.exitCode = 1; stop(); }
      else console.error(`API stopped (${signal || code}). Save a backend file to restart it.`);
    });
  };
  // Restarts only the API process tree when backend Python sources change, so a browser refresh reaches current code.
  const restartApi = () => restarting = restarting.then(async () => {
    if (stopping) return;
    console.log("Backend source changed. Restarting the API...");
    api.restarting = true;
    killTree(api);
    for (let attempt = 0; attempt < 50; attempt++) {
      try { await requireFreePort(8765); break; } catch { await new Promise(r => setTimeout(r, 100)); }
    }
    if (stopping) return;
    api = startApi();
    watchApi(api);
    try {
      await waitForApi(api);
      console.log("API restarted.");
    } catch (error) {
      console.error(`API restart failed: ${error.message} Save a backend file to retry.`);
    }
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { stop(); process.exitCode = 0; });
  watchApi(api);
  try {
    await waitForApi(api);
    apiReady = true;
    if (stopping) return;
    let timer;
    backendWatcher = watch(join(root, "hemyrso"), { recursive: true }, (_event, file) => {
      if (!file || !file.endsWith(".py") || file.includes("__pycache__")) return;
      clearTimeout(timer);
      timer = setTimeout(restartApi, 300);
    });
    vite = spawn(process.execPath, [join(root, "node_modules", "vite", "bin", "vite.js"), "--config", "vite.config.ts"],
      { cwd: root, stdio: "inherit" });
    vite.once("error", error => { console.error(`Vite failed: ${error.message}`); process.exitCode = 1; stop(); });
    vite.once("exit", (code, signal) => {
      if (!stopping) { console.error(`Vite stopped unexpectedly (${signal || code}).`); process.exitCode = 1; stop(); }
    });
  } catch (error) {
    stop();
    throw error;
  }
}

main().catch(error => { console.error(`Could not start BIMvsCloud: ${error.message}`); process.exitCode = 1; });
