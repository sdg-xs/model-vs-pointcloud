import {
  IfcImporter,
  IfcDecoderStream,
  IfcParserStream,
} from "@thatopen/fragments";
import * as WebIfc from "web-ifc";
import { geometrySettings, nonPhysicalClasses } from "./config";
const excluded = new Set(
  nonPhysicalClasses.map((name) => (WebIfc as Record<string, unknown>)[name]),
);
self.onmessage = async ({ data }) => {
  try {
    const importer = new IfcImporter();
    importer.wasm = {
      path: new URL("/wasm/", self.location.href).href,
      absolute: true,
    };
    importer.webIfcSettings = {
      COORDINATE_TO_ORIGIN: false,
      CIRCLE_SEGMENTS: 128,
    };
    importer.distanceThreshold = null;
    importer.geometryProcessSettings = { ...geometrySettings };
    const candidates: any[] = [];
    const entities = new Map<number, any>();
    let project: any;
    const prefixes: Record<string, number> = {
      MILLI: 0.001,
      CENTI: 0.01,
      DECI: 0.1,
      KILO: 1000,
      MICRO: 1e-6,
    };
    const stream = new Blob([data.bytes])
      .stream()
      .pipeThrough(new IfcDecoderStream())
      .pipeThrough(new IfcParserStream());
    for await (const entity of stream as any) {
      entities.set(entity.expressID, entity);
      if (entity.UnitsInContext) {
        if (project)
          throw Error(
            "Multiple IFC projects require explicit project selection",
          );
        project = entity;
      }
      if (
        entity.Representation &&
        entity.GlobalId?.value &&
        !excluded.has(entity.type)
      ) {
        candidates.push({ guid: entity.GlobalId.value, type: entity.type });
        importer.classes.elements.add(entity.type);
      }
    }
    const assignment = entities.get(project?.UnitsInContext?.value);
    const lengths = (assignment?.Units ?? [])
      .map((ref: any) => entities.get(ref.value))
      .filter((e: any) => e?.UnitType?.value === "LENGTHUNIT");
    if (lengths.length !== 1)
      throw Error("Missing or ambiguous project length unit");
    const length = lengths[0],
      prefix = length.Prefix?.value;
    const units = {
      name: prefix ? `${prefix}METRE` : "METRE",
      metresPerUnit: prefix ? prefixes[prefix] : 1,
    };
    if (length.Name?.value !== "METRE" || !Number.isFinite(units.metresPerUnit))
      throw Error(
        "Unsupported IFC length unit: requires explicit project SI metres/prefix",
      );
    for (const type of excluded) importer.classes.elements.delete(type as number);
    const fragments = await importer.process({
      bytes: data.bytes,
      id: data.id,
      progressCallback: (p) => self.postMessage({ progress: p }),
    });
    (
      self as unknown as {
        postMessage(message: unknown, transfer: Transferable[]): void;
      }
    ).postMessage({ fragments, units, candidates }, [
      fragments.buffer as ArrayBuffer,
    ]);
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
