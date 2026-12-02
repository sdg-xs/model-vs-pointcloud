export function createIfcPanel(host, viewer, getResults, onSelect) {
  host.innerHTML = `<div class="panel-heading"><h2>IFC navigation & properties</h2><span class="pill">That Open</span></div>
    <div class="ifc-layout"><div><label>Find an element<input id="ifc-search" type="search" placeholder="Name, IFC class or GlobalId"></label>
    <p id="ifc-status" class="hint" role="status">Open a project to read IFC data.</p><div id="ifc-tree" aria-label="IFC spatial structure and elements"></div></div>
    <div><h3 id="ifc-selected">No IFC element selected</h3><div class="row compact"><button id="focus-element" class="secondary" disabled>Focus</button><button id="isolate-element" class="secondary" disabled>Isolate</button><button id="show-all-elements" class="secondary">Show all</button></div>
    <p id="element-evidence" class="hint"></p><p class="hint">IFC attributes and property values retain their source units. Viewer coordinates and Z cuts use project metres.</p><div id="ifc-properties"></div></div></div>`;
  const $ = (id) => host.querySelector(`#${id}`);
  let worker, generation = 0, requestID = 0, project, geometry, selected, nodes = [], loaded = false;
  const status = (message) => { $("ifc-status").textContent = message; };
  function evidence() {
    const result = getResults(), index = geometry?.model.elements.findIndex((e) => e.guid === selected);
    let count = 0, within = 0;
    if (result && index >= 0) result.element_indices.forEach((value, i) => {
      if (value === index) { count++; if (!result.suspect[i]) within++; }
    });
    $("element-evidence").textContent = !selected ? "" : count
      ? `Sampled proximity evidence: ${within} / ${count} nearest-surface samples within threshold (${(100 * within / count).toFixed(1)}%). Active run only; display controls do not change this denominator.`
      : "No active measured samples attributed to this element. Unobserved surfaces remain unassessed.";
  }
  function renderTree() {
    const query = $("ifc-search").value.trim().toLowerCase();
    const list = $("ifc-tree"); list.replaceChildren();
    for (const node of nodes.filter((n) => `${n.name} ${n.type} ${n.guid}`.toLowerCase().includes(query))) {
      const button = document.createElement("button"); button.type = "button";
      button.className = "ifc-node"; button.style.paddingLeft = `${12 + node.depth * 12}px`;
      button.textContent = `${node.name || "Unnamed"} · ${node.type}`;
      button.title = node.guid || "No GlobalId";
      button.disabled = !node.guid;
      button.setAttribute("aria-pressed", String(node.guid === selected));
      button.onclick = () => { onSelect(node.guid); select(node.guid); };
      list.append(button);
    }
  }
  function showProperties(value) {
    const container = $("ifc-properties"); container.replaceChildren();
    // IFC references/measure wrappers are rendered as text; cap recursive display, not source data.
    function rows(object, prefix = "", depth = 0) {
      if (depth > 6 || object == null) return [[prefix, object == null ? "—" : "…"]];
      if (typeof object !== "object") return [[prefix, String(object)]];
      if ("value" in object && (typeof object.value !== "object" || object.value == null)) return [[prefix, String(object.value ?? "—")]];
      return Object.entries(object).flatMap(([key, item]) => rows(item, prefix ? `${prefix}.${key}` : key, depth + 1));
    }
    for (const [key, title] of [["attributes", "Attributes"], ["propertySets", "Occurrence property sets"], ["typePropertySets", "Type property sets"], ["materials", "Occurrence materials"], ["typeMaterials", "Type materials"], ["types", "Type properties"]]) {
      const details = document.createElement("details"), summary = document.createElement("summary");
      summary.textContent = title; details.append(summary); details.open = key === "attributes";
      const table = document.createElement("table"); table.className = "ifc-table";
      const entries = rows(value[key]);
      if (!entries.length) { const empty = document.createElement("p"); empty.className = "hint"; empty.textContent = "No data in this IFC."; details.append(empty); }
      for (const [name, text] of entries) { const tr = document.createElement("tr"); for (const cell of [name, text]) { const td = document.createElement("td"); td.textContent = cell; tr.append(td); } table.append(tr); }
      details.append(table); container.append(details);
    }
  }
  function select(guid) {
    selected = guid || undefined; requestID++;
    $("ifc-selected").textContent = selected || "No IFC element selected";
    $("ifc-properties").replaceChildren();
    const rendered = geometry?.model.elements.some((e) => e.guid === selected);
    $("focus-element").disabled = $("isolate-element").disabled = !rendered;
    evidence(); renderTree();
    if (!selected) return;
    if (loaded) {
      $("ifc-properties").textContent = "Reading IFC properties…";
      worker.postMessage({ type: "properties", token: requestID, guid: selected });
    }
  }
  function dispose() {
    generation++; requestID++;
    if (worker) {
      const previous = worker, timeout = setTimeout(() => previous.terminate(), 1000);
      previous.onerror = () => { clearTimeout(timeout); previous.terminate(); };
      previous.onmessage = ({data}) => {
        if (data.type === "dispose") { clearTimeout(timeout); previous.terminate(); }
      };
      previous.postMessage({type: "dispose"});
    }
    worker = undefined; loaded = false;
    project = geometry = selected = undefined; nodes = [];
    $("ifc-search").value = ""; select(); status("Open a project to read IFC data.");
  }
  function load(identity, value) {
    dispose(); project = identity; geometry = value;
    nodes = value.model.elements.map((e) => ({ ...e, depth: 0 })); renderTree();
    status("Reading local IFC structure…");
    const version = generation;
    try {
      worker = new Worker("/ifc-worker.js", { type: "module" });
    } catch (error) {
      status(`IFC data unavailable: ${error.message}. Scan review remains available.`);
      return;
    }
    worker.onerror = (event) => { if (version === generation) { loaded = false; status(`IFC data unavailable: ${event.message}. Scan review remains available.`); } };
    worker.onmessage = ({ data }) => {
      if (version !== generation || data.project !== project) return;
      if (data.type === "load") {
        if (data.error) { status(`IFC data unavailable: ${data.error}. Scan review remains available.`); return; }
        const seen = new Set(); nodes = [];
        function visit(node, depth) {
          const guid = node.GlobalId?.value;
          if (guid) seen.add(guid);
          nodes.push({ guid, name: node.Name?.value, type: node.type, depth });
          node.children.forEach((child) => visit(child, depth + 1));
        }
        visit(data.value, 0);
        value.model.elements.filter((e) => !seen.has(e.guid)).forEach((e) => nodes.push({ ...e, depth: 0 }));
        loaded = true; status(`${nodes.length} IFC navigation entries · local source`); renderTree();
        if (selected) select(selected);
      } else if (data.token === requestID && data.guid === selected) {
        if (data.error) $("ifc-properties").textContent = data.error;
        else if (data.value.guid !== selected) $("ifc-properties").textContent = "IFC identity did not match the selection.";
        else showProperties(data.value);
      }
    };
    worker.postMessage({ type: "load", token: generation, project });
  }
  $("ifc-search").oninput = renderTree;
  $("focus-element").onclick = () => viewer?.focusGuid(selected);
  $("isolate-element").onclick = () => viewer?.isolateGuid(selected);
  $("show-all-elements").onclick = () => viewer?.isolateGuid(null);
  return { load, dispose, select, evidence };
}
