import { createViewer } from "./viewer.js";
import { createIfcPanel } from "./ifc-panel.js";
import { createViewControls } from "./view-controls.js";

const $ = (id) => document.getElementById(id);
const text = (id, value) => {
  $(id).textContent = value;
};
const number = (value) =>
  Number(value).toLocaleString(undefined, { maximumFractionDigits: 3 });
const coords = (point) =>
  point.map((value) => Number(value).toFixed(4)).join(", ");
let state,
  geometry,
  results,
  loadedProject,
  loadedRevision,
  loadedRun,
  resultsProject,
  refreshGeneration = 0,
  busy = false,
  polling;
let pairs = [],
  pendingSource = null,
  pendingTarget = null,
  selectedSample = null,
  selectedFinding = null;
let viewer;
try {
  viewer = createViewer($("viewport"), picked);
} catch (error) {
  showError(
    `3D graphics could not start: ${error.message}. Enable WebGL and reopen this page. Project controls remain available.`,
  );
}
const ifcPanel = createIfcPanel($("ifc-panel"), viewer, () => currentResults() ? results : null, (guid) => {
  if (!ready() || isRunning()) return;
  viewer?.selectGuid(guid);
  text("selection-info", `GlobalId: ${guid}`);
});
const viewControls = createViewControls($("view-controls"), viewer, syncVisibility);

for (const kind of ["source", "target"]) {
  for (const axis of ["X", "Y", "Z"]) {
    const label = document.createElement("label");
    label.textContent = axis;
    const input = document.createElement("input");
    input.type = "number";
    input.step = "any";
    input.value = "0";
    input.id = `${kind}-${axis}`;
    input.setAttribute(
      "aria-label",
      `${kind === "source" ? "Scan" : "Model"} ${axis} control coordinate (m)`,
    );
    label.append(input);
    $(`${kind}-inputs`).append(label);
  }
}
for (const axis of ["X", "Y", "Z"]) {
  const row = document.createElement("div");
  row.className = "bounds-row";
  const caption = document.createElement("span");
  caption.textContent = axis;
  row.append(caption);
  for (const limit of ["minimum", "maximum"]) {
    const input = document.createElement("input");
    input.type = "number";
    input.step = "any";
    input.value = "0";
    input.id = `${axis}-${limit}`;
    input.setAttribute("aria-label", `${axis} ${limit} (m)`);
    input.addEventListener("input", updateRegion);
    row.append(input);
  }
  $("bounds-inputs").append(row);
}

async function api(path, method = "GET", body) {
  const response = await fetch(`/api/${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const value = await response.json();
  if (!response.ok)
    throw Error(
      typeof value.detail === "string"
        ? value.detail
        : `Local service returned ${response.status}`,
    );
  return value;
}
function showError(message) {
  text("error", message);
  $("error").hidden = false;
}
function clearError() {
  $("error").hidden = true;
}
function isRunning() {
  return busy || state?.job?.status === "running";
}
function ready() {
  return (
    !!geometry &&
    loadedProject === state?.project?.id &&
    state.project.status !== "invalid"
  );
}
function currentResults() {
  return (
    ready() && results && resultsProject === state.project.id &&
    results.id === state.project.active_run &&
    results.alignment_revision === state.project.alignment.revision
  );
}
function clearResults() {
  results = null;
  resultsProject = null;
  loadedRun = undefined;
  viewer?.setResults(null);
  clearResultSelection();
  renderResults();
}
function clearWorkspace() {
  ifcPanel.dispose();
  viewControls.reset();
  clearResults();
  geometry = null;
  loadedProject = loadedRevision = undefined;
  pairs = [];
  pendingSource = pendingTarget = null;
  for (const kind of ["source", "target"])
    for (const axis of ["X", "Y", "Z"]) $(`${kind}-${axis}`).value = "0";
  renderPairs();
  viewer?.clear();
  text("selection-info", "No element selected");
  text("model-count", "—");
  text("scan-count", "—");
  text("preview-caption", "No scan preview");
  text("alignment-badge", "Unavailable");
  text("alignment-caption", "Load project geometry to review alignment.");
  text("residuals", "No solved correspondence residuals.");
  $("evidence").replaceChildren();
  $("findings-list").replaceChildren();
  text("finding-count", "0");
}
function updateButtons() {
  const active = isRunning(),
    available = ready() && !active;
  $("import-button").disabled = active;
  $("open-project").disabled = active;
  $("confirm").disabled = !available || !!state?.project?.alignment.confirmed;
  $("solve").disabled =
    !available || pairs.length < 3 || !!pendingSource || !!pendingTarget;
  $("reset").disabled = !available;
  $("compare").disabled = !available || !state?.project?.alignment.confirmed;
  $("inspect-sample").disabled = !currentResults() || active;
  $("save-finding").disabled =
    !available ||
    (!selectedFinding && (!currentResults() || selectedSample === null));
  $("review-state").disabled = $("review-notes").disabled =
    $("save-finding").disabled;
  text(
    "compare-gate",
    state?.project?.alignment.confirmed
      ? "Uses the confirmed cloud-to-model transform."
      : "Confirm alignment to enable comparison.",
  );
}
function showJob(job) {
  text("job-status", job.stage || job.status);
  $("status-dot").className = `status-dot ${job.status}`;
  if (job.error) showError(job.error);
}
async function action(work) {
  if (isRunning()) return;
  ++refreshGeneration;
  clearTimeout(polling);
  busy = true;
  clearError();
  updateButtons();
  try {
    await work();
  } catch (error) {
    showError(error.message);
  } finally {
    busy = false;
    updateButtons();
  }
}
async function refresh() {
  const generation = ++refreshGeneration;
  const current = () => generation === refreshGeneration;
  let nextState;
  try {
    nextState = await api("state");
  } catch (error) {
    if (current()) throw error;
    return;
  }
  if (!current()) return;
  state = nextState;
  showJob(state.job);
  const project = state.project;
  if (!project) {
    clearWorkspace();
    text("project-name", "No project loaded");
    text("project-path", "Open or import local sources");
    for (const [id, value] of [
      ["ifc-path", state.defaults.ifc_path],
      ["scan-path", state.defaults.scan_path],
      ["output-dir", state.defaults.output_dir],
    ]) {
      if (!$(id).dataset.edited) $(id).value = value;
    }
  } else {
    text("project-name", project.name || project.id);
    text("project-path", project.output_dir);
    if (
      project.status === "ready" ||
      (!project.status && state.job.status === "ready")
    ) {
      if (loadedProject !== project.id) {
        clearWorkspace();
        updateButtons();
        let next;
        try {
          next = await api("geometry");
        } catch (error) {
          if (current()) throw error;
          return;
        }
        if (!current()) return;
        geometry = next;
        loadedProject = project.id;
        loadedRevision = undefined;
        loadedRun = undefined;
        viewer?.load(geometry);
        ifcPanel.load(project.id, geometry);
        viewControls.reset(geometry.model.bounds);
        setBounds(geometry.model.bounds);
        text("model-count", number(geometry.model.elements.length));
        text(
          "scan-count",
          number(geometry.scan.preview_count ?? geometry.scan.points.length),
        );
        text(
          "preview-caption",
          `Preview: ${number(geometry.scan.preview_count ?? geometry.scan.points.length)} of ${number(geometry.scan.valid_count)} valid points${geometry.scan.preview_sampled ? " · sampled" : ""}`,
        );
        $("project-panel").open = false;
      }
      if (loadedRevision !== project.alignment.revision) {
        clearResults();
        viewer?.setAlignment(project.alignment.matrix);
        loadedRevision = project.alignment.revision;
        clearResultSelection();
      }
      if (loadedRun !== project.active_run) {
        clearResults();
        updateButtons();
        let next = null;
        try {
          next = project.active_run ? await api("results") : null;
        } catch (error) {
          if (current()) throw error;
          return;
        }
        if (!current()) return;
        if (
          next &&
          (next.id !== project.active_run ||
            next.alignment_revision !== project.alignment.revision)
        )
          throw Error("Results no longer match the active run and alignment. Refresh the project.");
        results = next;
        resultsProject = project.id;
        loadedRun = project.active_run;
        viewer?.setResults(results);
        clearResultSelection();
        renderResults();
      }
      renderAlignment();
      renderEvidence();
      syncVisibility();
      renderFindings();
    } else {
      clearWorkspace();
    }
  }
  updateButtons();
  clearTimeout(polling);
  if (state.job.status === "running")
    polling = setTimeout(
      () =>
        refresh().catch((error) => {
          showError(error.message);
          polling = setTimeout(
            () => refresh().catch((error) => showError(error.message)),
            2000,
          );
        }),
      1000,
    );
}
function renderAlignment() {
  const alignment = state.project.alignment;
  text("alignment-badge", alignment.confirmed ? "Confirmed" : "Unconfirmed");
  text(
    "alignment-caption",
    `Revision ${alignment.revision} · ${alignment.confirmed ? "accepted for comparison" : "review overlay before comparison"}`,
  );
  text(
    "residuals",
    alignment.rms_mm === null
      ? "No solved correspondence residuals."
      : `Control-pair RMS: ${number(alignment.rms_mm)} mm · Residuals: ${(alignment.residuals_mm || []).map(number).join(", ")} mm`,
  );
}
function renderEvidence() {
  const target = $("evidence");
  target.replaceChildren();
  const add = (tag, value) => {
    const node = document.createElement(tag);
    node.textContent = value;
    target.append(node);
  };
  const scan = geometry.scan,
    model = geometry.model,
    summary = state.project.scan_summary || {};
  add(
    "p",
    `Preview: ${number(scan.preview_count ?? scan.points.length)} points. Retained import analysis sample: ${number(scan.sample_count)} / ${number(scan.valid_count)} valid records. Declared records: ${number(scan.declared_count)}. Excluded: ${summary.excluded_count ?? "see source import summary"}.`,
  );
  add(
    "p",
    `Import sampling: ${number(scan.voxel_m * 1000)} mm voxels, maximum ${number(scan.max_points)} points. Preview sampling and comparison sampling are separate.`,
  );
  add(
    "pre",
    `Model bounds (m): [${coords(model.bounds[0])}] → [${coords(model.bounds[1])}]\nScan common-frame bounds (m): [${coords(scan.bounds[0])}] → [${coords(scan.bounds[1])}]`,
  );
  add(
    "p",
    `Splat PLY: ${(scan.stations || []).map((station) => `#${station.index}: ${number(station.valid)} valid / ${number(station.declared)} declared`).join("; ")}`,
  );
  const warnings = [
    ...(state.project.model_summary?.warnings || []),
    ...(summary.warnings || []),
  ];
  if (warnings.length) {
    add(
      "strong",
      "Import warnings · unsupported and excluded data remain unassessed",
    );
    const list = document.createElement("ul");
    warnings.forEach((warning) => {
      const li = document.createElement("li");
      li.textContent =
        typeof warning === "string" ? warning : JSON.stringify(warning);
      list.append(li);
    });
    target.append(list);
    $("evidence-panel").open = true;
  }
}
function renderResults() {
  ifcPanel.evidence();
  text("result-count", results ? number(results.sample_count) : "—");
  text(
    "run-caption",
    results
      ? `${number(results.sample_count)} measured samples · ${number(results.tolerance_mm)} mm threshold`
      : "No measured samples",
  );
  const panel = $("run-info");
  panel.hidden = !results;
  if (results) {
    panel.textContent = `Run ${results.id} · Alignment revision ${results.alignment_revision}. ${number(results.sample_count)} measured samples, ${number(results.voxel_mm)} mm voxel, cap ${number(results.max_points)}. ${number(results.duration_s)} s. ${results.bounds ? `Region (m): [${coords(results.bounds[0])}] → [${coords(results.bounds[1])}].` : "Full retained scan region."} ${(results.warnings || []).join(" ")}`;
    $("sample-index").max = results.points.length - 1;
  }
}
function renderFindings() {
  const findings = state.project?.findings || [];
  text("finding-count", findings.length);
  const list = $("findings-list");
  list.replaceChildren();
  if (!findings.length) {
    const empty = document.createElement("p");
    empty.className = "empty-text";
    empty.textContent =
      "No reviewed findings yet. Select a measured sample after comparison.";
    list.append(empty);
  }
  findings
    .slice()
    .reverse()
    .forEach((finding) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "finding-item";
      button.textContent = `${finding.guid || "Unknown element"} · ${finding.state} · ${number(finding.distance_mm)} mm`;
      const provenance = document.createElement("small");
      provenance.textContent = `Run ${finding.run_id} · Sample ${finding.sample_index} · ${finding.notes || "No notes"}`;
      button.append(provenance);
      button.addEventListener("click", () => selectFinding(finding));
      list.append(button);
    });
}
function clearResultSelection() {
  ifcPanel.select();
  selectedSample = null;
  selectedFinding = null;
  viewer?.clearSelection();
  text("selection-info", "No element selected");
  $("sample-index").value = "0";
  $("sample-index").removeAttribute("max");
  text("review-title", "No sample selected");
  text(
    "sample-detail",
    "Click a coloured measurement or enter its sample index.",
  );
  $("review-notes").value = "";
  $("review-state").value = "unreviewed";
  text("save-status", "");
}
function selectSample(index) {
  if (
    !currentResults() ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= results.points.length
  )
    throw Error("Select a measured sample index within the active run.");
  const existing = state.project.findings.find(
    (finding) =>
      finding.run_id === results.id && finding.sample_index === index,
  );
  if (existing) {
    selectFinding(existing);
    return;
  }
  selectedSample = index;
  selectedFinding = null;
  const elementIndex = results.element_indices[index],
    element = geometry.model.elements[elementIndex];
  viewer?.selectPoint(results.points[index], elementIndex);
  ifcPanel.select(element?.guid);
  text("review-title", element?.guid || "Unknown candidate element");
  text(
    "sample-detail",
    `Sample ${index} · ${number(results.distances_mm[index])} mm unsigned distance / ${number(results.tolerance_mm)} mm threshold · ${results.suspect[index] ? "Suspected deviation" : "Within threshold"} · ${element?.type || ""} · [${coords(results.points[index])}] m · Run ${results.id}`,
  );
  text(
    "selection-info",
    `${element?.type || "Candidate"} · GlobalId: ${element?.guid || "unavailable"} · Measured sample ${index} · ${number(results.distances_mm[index])} mm`,
  );
  $("sample-index").value = index;
  $("review-notes").value = "";
  $("review-state").value = "unreviewed";
  text("save-status", "");
  updateButtons();
}
function selectFinding(finding) {
  if (!ready() || !state.project.findings.some((item) =>
    item.id === finding.id && item.run_id === finding.run_id)) return;
  selectedFinding = finding;
  selectedSample = finding.run_id === results?.id ? finding.sample_index : null;
  text("review-title", finding.guid || "Unknown candidate element");
  text(
    "sample-detail",
    `${number(finding.distance_mm)} mm unsigned distance / ${number(finding.tolerance_mm)} mm threshold · ${finding.element_type || ""} · [${coords(finding.location)}] m · Sample ${finding.sample_index} · Run ${finding.run_id}${finding.run_id !== results?.id ? " · Historical finding (overlay belongs to active run)" : ""}`,
  );
  $("review-state").value = finding.state;
  $("review-notes").value = finding.notes || "";
  text("save-status", "");
  text("selection-info", `GlobalId: ${finding.guid || "unavailable"} · Finding from run ${finding.run_id}`);
  viewer?.selectPoint(
    finding.location,
    geometry.model.elements.findIndex((element) => element.guid === finding.guid),
  );
  ifcPanel.select(finding.guid);
  updateButtons();
}
function renderPairs() {
  text(
    "pair-status",
    `${pairs.length} complete pairs${pendingSource || pendingTarget ? " · incomplete pair" : ""}`,
  );
  const list = $("pair-list");
  list.replaceChildren();
  pairs.forEach((pair, index) => {
    const li = document.createElement("li");
    li.textContent = `Scan [${coords(pair.source)}] → Model [${coords(pair.target)}] `;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "text-button";
    button.textContent = "Remove";
    button.setAttribute("aria-label", `Remove pair ${index + 1}`);
    button.onclick = () => {
      pairs.splice(index, 1);
      renderPairs();
    };
    li.append(button);
    list.append(li);
  });
  if (pendingSource || pendingTarget) {
    const li = document.createElement("li");
    li.textContent = `Picked ${pendingSource ? "scan" : "model"} point. Pick the corresponding ${pendingSource ? "model" : "scan"} point to complete the pair.`;
    list.append(li);
  }
  updateButtons();
}
function picked(pick) {
  if (!ready() || isRunning()) return;
  try {
    if (pick.kind === "sample") {
      selectSample(pick.index);
      return;
    }
    if (pick.kind === "element") {
      ifcPanel.select(pick.element.guid);
      text(
        "selection-info",
        `${pick.element.type} · ${pick.element.name || "Unnamed"} · GlobalId: ${pick.element.guid} · [${coords(pick.point)}] m`,
      );
      return;
    }
    if (pick.kind === "source") pendingSource = pick.point;
    else pendingTarget = pick.point;
    for (const [index, axis] of ["X", "Y", "Z"].entries())
      $(`${pick.kind}-${axis}`).value = pick.point[index];
    if (pendingSource && pendingTarget) {
      pairs.push({ source: pendingSource, target: pendingTarget });
      pendingSource = pendingTarget = null;
    }
    $("pick-mode").value = pick.kind === "source" ? "target" : "source";
    $("pick-mode").dispatchEvent(new Event("change"));
    renderPairs();
  } catch (error) {
    showError(error.message);
  }
}
function readBounds() {
  const bounds = ["minimum", "maximum"].map((limit) =>
    ["X", "Y", "Z"].map((axis) => {
      const input = $(`${axis}-${limit}`);
      if (!input.value.trim() || !input.validity.valid)
        throw Error("Enter a finite coordinate in every region field.");
      return Number(input.value);
    }),
  );
  if (
    bounds.flat().some((value) => !Number.isFinite(value)) ||
    bounds[0].some((value, index) => value > bounds[1][index])
  )
    throw Error(
      "Region minimums must be finite and no greater than their maximums.",
    );
  return bounds;
}
function updateRegion() {
  $("region-fields").disabled = !$("use-region").checked;
  try {
    viewer?.setRegion($("use-region").checked ? readBounds() : null);
  } catch {
    viewer?.setRegion(null);
  }
}
function setBounds(bounds) {
  ["minimum", "maximum"].forEach((limit, i) =>
    ["X", "Y", "Z"].forEach((axis, j) => {
      $(`${axis}-${limit}`).value = bounds[i][j];
    }),
  );
  updateRegion();
}
function syncVisibility() {
  viewer?.visibility(
    $("show-model").checked,
    $("show-scan").checked,
    $("show-results").checked,
  );
}
for (const id of ["show-model", "show-scan", "show-results"])
  $(id).onchange = syncVisibility;
for (const id of ["ifc-path", "scan-path", "output-dir"])
  $(id).oninput = () => {
    $(id).dataset.edited = "true";
  };
$("fit").onclick = () => viewer?.fit();
$("pick-mode").onchange = () => {
  viewer?.setMode($("pick-mode").value);
  text(
    "pick-hint",
    {
      source: "Pick a point from the visible scan",
      target: "Pick the corresponding model surface",
      inspect: "Click a model surface or measurement",
    }[$("pick-mode").value],
  );
};
$("use-region").onchange = updateRegion;
$("model-bounds").onclick = () => geometry && setBounds(geometry.model.bounds);
$("clear-pairs").onclick = () => {
  pairs = [];
  pendingSource = pendingTarget = null;
  renderPairs();
};
$("add-pair").onclick = () => {
  const read = (kind) =>
    ["X", "Y", "Z"].map((axis) => {
      const input = $(`${kind}-${axis}`);
      if (!input.value.trim() || !input.validity.valid)
        throw Error("Enter three finite coordinates for each control point.");
      return Number(input.value);
    });
  try {
    const source = read("source"),
      target = read("target");
    if ([...source, ...target].some((x) => !Number.isFinite(x)))
      throw Error("Coordinates must be finite.");
    pairs.push({ source, target });
    pendingSource = pendingTarget = null;
    renderPairs();
  } catch (error) {
    showError(error.message);
  }
};
$("import-form").onsubmit = (event) => {
  event.preventDefault();
  action(async () => {
    clearWorkspace();
    const response = await api("project", "POST", {
      ifc_path: $("ifc-path").value,
      scan_path: $("scan-path").value,
      output_dir: $("output-dir").value,
    });
    showJob(response.job);
    await refresh();
  });
};
$("open-project").onclick = () =>
  action(async () => {
    clearWorkspace();
    await api("project/open", "POST", { output_dir: $("output-dir").value });
    await refresh();
  });
$("solve").onclick = () =>
  action(async () => {
    await api("alignment", "POST", {
      source_points: pairs.map((pair) => pair.source),
      target_points: pairs.map((pair) => pair.target),
    });
    await refresh();
  });
$("reset").onclick = () =>
  action(async () => {
    await api("alignment", "DELETE");
    pairs = [];
    pendingSource = pendingTarget = null;
    renderPairs();
    await refresh();
  });
$("confirm").onclick = () =>
  action(async () => {
    await api("alignment/confirm", "POST");
    await refresh();
  });
$("compare").onclick = () =>
  action(async () => {
    const positive = (id) => {
      const input = $(id),
        value = Number(input.value);
      if (
        !input.value ||
        !input.validity.valid ||
        !Number.isFinite(value) ||
        value <= 0
      )
        throw Error(
          "Comparison settings must be finite, positive numbers; maximum points must be an integer from 1 to 1,000,000.",
        );
      return value;
    };
    const response = await api("compare", "POST", {
      bounds: $("use-region").checked ? readBounds() : null,
      tolerance_mm: positive("tolerance"),
      voxel_mm: positive("voxel"),
      max_points: positive("max-points"),
    });
    showJob(response.job);
    await refresh();
  });
$("inspect-sample").onclick = () => {
  try {
    selectSample(Number($("sample-index").value));
    clearError();
  } catch (error) {
    showError(error.message);
  }
};
$("save-finding").onclick = () =>
  action(async () => {
    const review = {
      state: $("review-state").value,
      notes: $("review-notes").value,
    };
    const finding = selectedFinding
      ? await api(`findings/${selectedFinding.id}`, "PATCH", review)
      : await api("findings", "POST", {
          sample_index: selectedSample,
          ...review,
        });
    await refresh();
    selectFinding(finding);
    text("save-status", "Saved locally");
  });
$("export-all").onchange = () => {
  $("export-csv").href =
    `/api/export.csv?include_all=${$("export-all").checked}`;
};
$("export-csv").onclick = (event) => {
  if (!state?.project) {
    event.preventDefault();
    showError("Open a project before exporting findings.");
  }
};
refresh().catch((error) =>
  showError(`Cannot load local workspace: ${error.message}`),
);
