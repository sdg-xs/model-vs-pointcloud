export function createViewControls(host, viewer, syncVisibility) {
  host.innerHTML = `<div class="row compact"><label>Display<select id="display-preset" aria-label="Display"><option value="overlay">Overlay</option><option value="scan">Scan</option><option value="model">Model</option></select></label>
    <label>Camera<select id="camera-preset" aria-label="Camera"><option value="isometric">Isometric</option><option value="top">Top</option><option value="interior">Interior</option></select></label>
    <label class="check"><input id="category-colors" type="checkbox" checked>IFC category colours</label>
    <label class="check"><input id="clip-enabled" type="checkbox">Upper Z cut</label><label>Project Z (m)<input id="clip-height" type="number" step="any" disabled></label></div>
    <p class="hint">Display controls preserve the active comparison and all sampled evidence. F fits the visible scene.</p>`;
  const $ = (id) => document.getElementById(id);
  function clip() {
    $("clip-height").disabled = !$("clip-enabled").checked;
    const value = $("clip-height").valueAsNumber;
    viewer?.setClip($("clip-enabled").checked && Number.isFinite(value) ? value : null);
  }
  $("display-preset").onchange = () => {
    const preset = $("display-preset").value;
    $("show-model").checked = preset !== "scan";
    $("show-scan").checked = preset !== "model";
    $("show-results").checked = preset === "overlay";
    syncVisibility();
  };
  $("camera-preset").onchange = () => viewer?.preset($("camera-preset").value);
  $("category-colors").onchange = () => viewer?.categoryColors($("category-colors").checked);
  $("clip-enabled").onchange = clip; $("clip-height").oninput = clip;
  document.addEventListener("keydown", (event) => {
    if (event.key.toLowerCase() !== "f" || event.ctrlKey || event.metaKey || event.altKey ||
      event.target.closest("input, textarea, select, button, [contenteditable]")) return;
    event.preventDefault(); viewer?.fit();
  });
  return { reset(bounds) {
    $("clip-enabled").checked = false;
    $("clip-height").value = bounds?.[1][2] ?? "";
    $("camera-preset").value = "isometric";
    clip();
  } };
}
