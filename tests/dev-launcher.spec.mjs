import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";

if (process.platform !== "win32") {
  console.log("SKIP Windows development launcher");
} else {
  const blocker = createServer();
  await new Promise((resolve, reject) => {
    blocker.once("error", error => error.code === "EADDRINUSE" ? resolve() : reject(error));
    blocker.listen(8765, "127.0.0.1", resolve);
  });
  try {
    const child = spawn(process.execPath, ["frontend/dev.mjs"], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", chunk => output += chunk);
    child.stderr.on("data", chunk => output += chunk);
    const code = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", resolve);
    });
    assert.equal(code, 1);
    assert.match(output, /Port 8765 is unavailable/);
    console.log("PASS development launcher refuses to replace an existing API");
  } finally {
    if (blocker.listening) await new Promise(resolve => blocker.close(resolve));
  }
}
