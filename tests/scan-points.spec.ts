import assert from "node:assert/strict";
import { decodeScanPoints } from "../web/src/model/scan-points";

const makePly = (lines: string[], payload: Uint8Array) =>
  new Blob([lines.join("\r\n") + "\r\n", payload]);
const header = (count: number) => [
  "ply", "format binary_little_endian 1.0", "comment reordered fields",
  `element vertex ${count}`, "property uchar intensity", "property double z",
  "property double x", "property double y", "end_header",
];
const count = 100_003;
const bytes = new Uint8Array(count * 25);
const view = new DataView(bytes.buffer);
for (let i = 0; i < count; i++) {
  const base = i * 25;
  view.setUint8(base, i % 256);
  view.setFloat64(base + 1, i === 52 ? NaN : 33 + i / 1000, true);
  view.setFloat64(base + 9, 583751.123456789 + i / 1000, true);
  view.setFloat64(base + 17, 6638565.123456789 + i / 1000, true);
}
const file = makePly(header(count), bytes);
const points = await decodeScanPoints(file);
assert.equal(points.length / 3, count - 1);
assert.equal(points[0], view.getFloat64(9, true));
assert.equal(points[1], view.getFloat64(17, true));
assert.equal(points[2], view.getFloat64(1, true));
assert.equal(points[52 * 3], view.getFloat64(53 * 25 + 9, true));
assert.equal(points[points.length - 1], view.getFloat64((count - 1) * 25 + 1, true));
await assert.rejects(decodeScanPoints(file.slice(0, file.size - 1)), /payload size/);
await assert.rejects(decodeScanPoints(makePly(header(1).map(l => l === "property double x" ? "property list uchar double x" : l), bytes.slice(0, 25))), /Unsupported PLY property/);
await assert.rejects(decodeScanPoints(new Blob(["ply\nformat ascii 1.0\nend_header\n"])), /binary little-endian/);
const invalid = new Uint8Array(25);
new DataView(invalid.buffer).setFloat64(1, Infinity, true);
await assert.rejects(decodeScanPoints(makePly(header(1), invalid)), /No valid finite/);
console.log("PASS full-resolution PLY decoder, precision, filtering and validation");
