import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({
  executablePath:
    process.env.CHROME_PATH ||
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
  args: ["--use-angle=swiftshader", "--enable-webgl"],
});
const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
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
  comparison = null;
const job = () => ({
  status: running ? "running" : project ? "ready" : "idle",
  stage: running ? "Decoding E57 station 1" : "Ready",
  error: null,
});
await page.route("**/api/**", async (route) => {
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
        e57_path: "scan.e57",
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
  } else if (url.pathname === "/api/results") response = comparison;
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
        "content-disposition": 'attachment; filename="hemyrso-findings.csv"',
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
  await page.goto(process.env.BASE_URL || "http://127.0.0.1:8765");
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
  await page.getByRole("status").filter({ hasText: "Decoding E57" }).waitFor();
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
  await page.getByLabel("Review notes").fill('Checked locally, "confirmed".');
  await page.getByLabel("Review state").selectOption("confirmed");
  await page.getByRole("button", { name: "Save finding", exact: true }).click();
  await page.getByRole("button", { name: /TEST-WALL.*confirmed/ }).waitFor();
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download CSV" }).click();
  assert.equal((await download).suggestedFilename(), "hemyrso-findings.csv");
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
  console.log(
    "PASS: import feedback, paired alignment solve, confirmation gate, numeric region, measured sample review/update, notes, CSV and responsive layout in real Chrome.",
  );
} finally {
  await browser.close();
}
