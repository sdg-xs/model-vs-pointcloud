/**
 * Narrow build-time correction for @thatopen/fragments 3.4.8 (MIT).
 * Upstream: https://github.com/ThatOpen/engine_fragment
 * The IFC reader rounds occurrence axes to 0.001, producing millimetre drift.
 * This leaves the installed package untouched and refuses unknown upstream bytes.
 */
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
const expected =
  "76a554c291004ed5032e1ae93b8a0ad079da111a255d9632d7e16d3ca60aafa9";
export const precisionPatchId = "fragments-3.4.8-placement-1e9-v1";
export function patchPlacementPrecision(source) {
  const actual = createHash("sha256").update(source).digest("hex");
  if (actual !== expected)
    throw Error(
      `That Open placement patch requires reviewed 3.4.8 source; expected ${expected}, received ${actual}`,
    );
  const before = "const p = 1e3;\n    const ap = 1e5;";
  if (source.split(before).length !== 2)
    throw Error("That Open placement precision site is not unique");
  return source.replace(before, "const p = 1e9;\n    const ap = 1e9;");
}
export function placementPrecisionPlugin() {
  return {
    name: precisionPatchId,
    setup(build) {
      build.onLoad(
        {
          filter:
            /[\\/]IfcImporter[\\/]src[\\/]geometry[\\/]ifc-file-reader\.mjs$/,
        },
        async (args) => ({
          contents: patchPlacementPrecision(await readFile(args.path, "utf8")),
          loader: "js",
        }),
      );
    },
  };
}
