import { IfcAPI } from "web-ifc";

let api, modelID, project;
const ids = new Map();
function close() {
  if (modelID !== undefined) api.CloseModel(modelID);
  api?.Dispose();
  api = undefined;
  modelID = undefined;
  ids.clear();
}
self.onmessage = async ({ data: request }) => {
  const { type, token, guid } = request;
  try {
    if (type === "dispose") { close(); self.postMessage({type, token, project}); return; }
    if (type === "load") {
      close();
      project = request.project;
      const response = await fetch("/api/ifc", { cache: "no-store" });
      if (!response.ok) throw Error(`IFC source unavailable (${response.status})`);
      if (response.headers.get("X-Hemyrso-Project") !== project)
        throw Error("IFC source belongs to a different project. Refresh the workspace.");
      api = new IfcAPI();
      api.SetWasmPath(new URL("./", self.location.href).href, true);
      await api.Init(undefined, true);
      modelID = api.OpenModel(new Uint8Array(await response.arrayBuffer()));
      if (modelID < 0) { modelID = undefined; throw Error("IFC could not be opened"); }
      const tree = await api.properties.getSpatialStructure(modelID, true);
      function visit(node) {
        if (typeof node.GlobalId?.value === "string") ids.set(node.GlobalId.value, node.expressID);
        node.children.forEach(visit);
      }
      visit(tree);
      self.postMessage({ type, token, project, value: tree });
      return;
    }
    if (!api || modelID === undefined) throw Error("IFC data is not ready");
    const id = ids.get(guid) ?? api.GetExpressIdFromGuid(modelID, guid);
    if (typeof id !== "number") throw Error("This GlobalId is absent from the active IFC");
    const p = api.properties;
    // web-ifc 0.0.78's type-pset helper assumes HasPropertySets is iterable;
    // valid type objects in the workshop model have this optional field unset.
    const typeObjects = await p.getTypeProperties(modelID, id, false);
    const typePsets = Promise.all(typeObjects.flatMap((type) => type.HasPropertySets ?? [])
      .map((reference) => api.GetLine(modelID, reference.value, true)));
    const [attributes, propertySets, typePropertySets, materials, typeMaterials, types] = await Promise.all([
      p.getItemProperties(modelID, id), p.getPropertySets(modelID, id, true),
      typePsets, p.getMaterialsProperties(modelID, id, true),
      p.getMaterialsProperties(modelID, id, true, true), p.getTypeProperties(modelID, id, true),
    ]);
    self.postMessage({ type, token, project, guid, value: {
      attributes, propertySets, typePropertySets, materials, typeMaterials, types,
      guid: attributes.GlobalId?.value,
    } });
  } catch (error) {
    self.postMessage({ type, token, project, guid, error: error.message });
  }
};
