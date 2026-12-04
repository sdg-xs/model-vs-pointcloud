import assert from "node:assert/strict";
import { ApiError, DevelopmentClient } from "../web/src/api/development-client";
import { describeError } from "../web/src/workspace/errors";

const capacity = describeError("Insufficient memory for C2M comparison; use a smaller scan or free system resources",
  { status: "failed", kind: "comparison" });
assert.equal(capacity.action, "use-voxel");
assert.match(capacity.details, /Insufficient memory/);
assert.equal(describeError("Estimated disk is insufficient for the voxel sample; increase the voxel size").action, "use-voxel");

const interruptedComparison = describeError("Processing was interrupted because the application service restarted; run it again",
  { status: "interrupted", kind: "comparison" });
assert.equal(interruptedComparison.action, "retry-compare");
const interruptedScan = describeError("Processing was interrupted", { status: "interrupted", kind: "scan" });
assert.equal(interruptedScan.action, undefined);
assert.match(interruptedScan.guidance, /Upload the scan file again/);

assert.equal(describeError("Stale project, model, scan or alignment revision; refresh state").title,
  "The project changed while you were working");
assert.equal(describeError("Scan transform failed: Stale project, model, scan or alignment revision; refresh state").title,
  "The project changed while you were working");
assert.equal(describeError("Scan points unavailable. Invalid point data from scan worker").action, "reload-scan");
assert.equal(describeError("Gaussian splats could not load. out of memory").action, "reload-scan");
assert.equal(describeError("The application service could not be reached").action, "reconnect");
assert.equal(describeError("CCCoreLib worker failed (1): Invalid worker input signature").title, "The comparison engine is unavailable");
assert.equal(describeError("CCCoreLib worker failed (1): Invalid worker input signature", { status: "failed", kind: "comparison" },
  { engineAvailable: true }).action, "retry-compare");
assert.equal(describeError("[WinError 5] Access is denied: 'C:\\data\\.hemyrso\\workspaces\\p\\manifest.tmp' -> 'manifest.json'").title,
  "Project files are temporarily in use");
assert.equal(describeError("No scan points in the selected region").title, "No scan points to compare");
// Jobs saved before job kinds were recorded.
assert.equal(describeError("CCCoreLib worker failed (1): Invalid worker input signature", { status: "failed" },
  { engineAvailable: true }).action, "retry-compare");
assert.equal(describeError("No active results for the current alignment").action, "reload-results");
const unknown = describeError("Something odd");
assert.equal(unknown.title, "Something went wrong");
assert.equal(unknown.guidance, "Something odd");

const realFetch = globalThis.fetch;
const failWith = async (respond: () => Promise<Response>) => {
  globalThis.fetch = respond as typeof fetch;
  try {
    await new DevelopmentClient().listProjects();
  } catch (error) {
    return error as ApiError;
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.fail("request should fail");
};
const validation = await failWith(async () => Response.json(
  { detail: [{ loc: ["body", "voxel_mm"], msg: "Input should be greater than 0" }] }, { status: 422 }));
assert.equal(validation.status, 422);
assert.equal(validation.message, "Invalid request: voxel_mm: Input should be greater than 0");
const gateway = await failWith(async () => new Response("<html>Bad gateway</html>", { status: 502, statusText: "Bad Gateway" }));
assert.equal(gateway.message, "Request failed (502 Bad Gateway)");
assert.equal(describeError(gateway.message).title, "The application service hit an unexpected error");
const plain = await failWith(async () => new Response("Proxy timeout", { status: 504 }));
assert.equal(plain.message, "Proxy timeout");
const empty = await failWith(async () => new Response("", { status: 500, statusText: "Internal Server Error" }));
assert.equal(empty.message, "Request failed (500 Internal Server Error)");
assert.equal(describeError(empty.message).title, "The application service hit an unexpected error");
const offline = await failWith(async () => { throw new TypeError("Failed to fetch"); });
assert.ok(offline instanceof ApiError && offline.network);
assert.equal(describeError(offline.message).action, "reconnect");
const proxied = await failWith(async () => Response.json({ detail: "The application service could not be reached" },
  { status: 503, headers: { "X-Service-Unreachable": "1" } }));
assert.ok(proxied.network);
console.log("PASS error catalog and client error formatting");
