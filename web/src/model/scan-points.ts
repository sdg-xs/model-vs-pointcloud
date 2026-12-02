type ScalarReader = { size: number; read: (view: DataView, offset: number) => number };

const types: Record<string, ScalarReader> = {
  char: {size: 1, read: (v, o) => v.getInt8(o)},
  int8: {size: 1, read: (v, o) => v.getInt8(o)},
  uchar: {size: 1, read: (v, o) => v.getUint8(o)},
  uint8: {size: 1, read: (v, o) => v.getUint8(o)},
  short: {size: 2, read: (v, o) => v.getInt16(o, true)},
  int16: {size: 2, read: (v, o) => v.getInt16(o, true)},
  ushort: {size: 2, read: (v, o) => v.getUint16(o, true)},
  uint16: {size: 2, read: (v, o) => v.getUint16(o, true)},
  int: {size: 4, read: (v, o) => v.getInt32(o, true)},
  int32: {size: 4, read: (v, o) => v.getInt32(o, true)},
  uint: {size: 4, read: (v, o) => v.getUint32(o, true)},
  uint32: {size: 4, read: (v, o) => v.getUint32(o, true)},
  float: {size: 4, read: (v, o) => v.getFloat32(o, true)},
  float32: {size: 4, read: (v, o) => v.getFloat32(o, true)},
  double: {size: 8, read: (v, o) => v.getFloat64(o, true)},
  float64: {size: 8, read: (v, o) => v.getFloat64(o, true)},
};

async function header(file: Blob): Promise<{ lines: string[]; offset: number }> {
  const lines: string[] = [];
  const decoder = new TextDecoder();
  let pending = "";
  for (let start = 0; start < file.size; start += 65536) {
    const bytes = new Uint8Array(await file.slice(start, start + 65536).arrayBuffer());
    let segment = 0;
    for (let i = 0; i < bytes.length; i++) {
      if (bytes[i] > 127) throw Error("PLY header is not ASCII");
      if (bytes[i] !== 10) continue;
      const line = (pending + decoder.decode(bytes.subarray(segment, i))).trim();
      pending = "";
      segment = i + 1;
      if (line === "end_header") return {lines, offset: start + i + 1};
      lines.push(line);
      if (lines.length > 10001) throw Error("PLY header has too many lines");
    }
    pending += decoder.decode(bytes.subarray(segment));
  }
  throw Error("Unterminated PLY header");
}

export async function decodeScanPoints(file: Blob): Promise<Float64Array> {
  const {lines, offset} = await header(file);
  if (lines[0] !== "ply" || !lines.includes("format binary_little_endian 1.0"))
    throw Error("Only binary little-endian PLY scans are supported");
  const elements = lines.filter(line => line.startsWith("element ")).map(line => line.split(/\s+/));
  if (elements.length !== 1 || elements[0][1] !== "vertex" || !/^\d+$/.test(elements[0][2] ?? ""))
    throw Error("PLY must contain exactly one vertex element");
  const count = Number(elements[0][2]);
  if (!Number.isSafeInteger(count) || count < 1) throw Error("PLY contains an invalid vertex count");
  let stride = 0;
  const fields = new Map<string, {offset: number; type: ScalarReader}>();
  for (const line of lines) {
    const parts = line.split(/\s+/);
    if (parts[0] !== "property") continue;
    const type = Object.hasOwn(types, parts[1]) ? types[parts[1]] : undefined;
    if (!type || !parts[2] || fields.has(parts[2])) throw Error(`Unsupported PLY property: ${line}`);
    fields.set(parts[2], {offset: stride, type});
    stride += type.size;
  }
  const x = fields.get("x"), y = fields.get("y"), z = fields.get("z");
  if (!x || !y || !z) throw Error("PLY vertices require x, y and z");
  if (!Number.isSafeInteger(count * stride) || file.size !== offset + count * stride)
    throw Error("PLY payload size does not match its header");

  const positions = new Float64Array(count * 3);
  const chunkSize = Math.max(1, Math.floor(4 * 1024 * 1024 / stride));
  let written = 0;
  for (let start = 0; start < count; start += chunkSize) {
    const rows = Math.min(chunkSize, count - start);
    const buffer = await file.slice(offset + start * stride, offset + (start + rows) * stride).arrayBuffer();
    if (buffer.byteLength !== rows * stride) throw Error("PLY vertex data was truncated");
    const view = new DataView(buffer);
    for (let row = 0; row < rows; row++) {
      const base = row * stride;
      const px = x.type.read(view, base + x.offset);
      const py = y.type.read(view, base + y.offset);
      const pz = z.type.read(view, base + z.offset);
      if (Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz)) {
        positions[written++] = px;
        positions[written++] = py;
        positions[written++] = pz;
      }
    }
  }
  if (!written) throw Error("No valid finite PLY vertices");
  return positions.subarray(0, written);
}
