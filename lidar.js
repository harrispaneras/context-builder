// LiDAR tile reader (LAS / LAZ) - runs in the browser (and in Node for tests).
// Keeps only points inside a box (in the file's own coordinates, MGA metres for NSW tiles).

export function parseHeader(buf) {
  const dv = new DataView(buf instanceof ArrayBuffer ? buf : buf.buffer, buf.byteOffset || 0);
  const sig = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (sig !== "LASF") throw new Error("not a LAS/LAZ file");
  const verMinor = dv.getUint8(25);
  const headerSize = dv.getUint16(94, true);
  const offsetToPoints = dv.getUint32(96, true);
  const numVlrs = dv.getUint32(100, true);
  const rawFormat = dv.getUint8(104);
  const format = rawFormat & 0x3f;
  const compressed = (rawFormat & 0x80) !== 0 || (rawFormat & 0x40) !== 0;
  const recordLength = dv.getUint16(105, true);
  let count = dv.getUint32(107, true);
  if (verMinor >= 4 && headerSize >= 255) {
    const big = Number(dv.getBigUint64(247, true));
    if (big) count = big;
  }
  const f64 = (o) => dv.getFloat64(o, true);
  // find a coordinate system hint in the VLRs (GDA2020 vs GDA94)
  let crs = "";
  let p = headerSize;
  for (let i = 0; i < numVlrs && p + 54 <= offsetToPoints; i++) {
    const recLen = dv.getUint16(p + 20, true);
    const body = new Uint8Array(dv.buffer, dv.byteOffset + p + 54, Math.min(recLen, 4000));
    let txt = "";
    for (const b of body) if (b >= 32 && b < 127) txt += String.fromCharCode(b);
    if (/GDA|MGA|EPSG|7856|28356|7844|4283/i.test(txt)) crs += txt.slice(0, 300) + " ";
    p += 54 + recLen;
  }
  return {
    version: `1.${verMinor}`, format, compressed, recordLength, count, offsetToPoints,
    scale: [f64(131), f64(139), f64(147)], offset: [f64(155), f64(163), f64(171)],
    max: [f64(179), f64(195), f64(211)], min: [f64(187), f64(203), f64(219)],
    datum: /2020|7856|7844/.test(crs) ? "GDA2020" : /GDA94|GDA 1994|28356|4283/i.test(crs) ? "GDA94" : "unknown",
  };
}

// box: {xmin, xmax, ymin, ymax} in file coordinates. lazFactory: async () => LazPerf module (only for LAZ).
export async function readPoints(arrayBuffer, box, lazFactory, onProgress = () => {}) {
  const h = parseHeader(arrayBuffer);
  if (h.max[0] < box.xmin || h.min[0] > box.xmax || h.max[1] < box.ymin || h.min[1] > box.ymax)
    return { header: h, n: 0, x: new Float64Array(0), y: new Float64Array(0), z: new Float32Array(0), c: new Uint8Array(0) };
  const classOffset = h.format >= 6 ? 16 : 15;
  const classMask = h.format >= 6 ? 0xff : 0x1f;
  const [sx, sy, sz] = h.scale, [ox, oy, oz] = h.offset;
  // integer box limits for a fast reject before scaling
  const ixmin = Math.floor((box.xmin - ox) / sx), ixmax = Math.ceil((box.xmax - ox) / sx);
  const iymin = Math.floor((box.ymin - oy) / sy), iymax = Math.ceil((box.ymax - oy) / sy);
  let cap = 1 << 20, n = 0;
  let X = new Float64Array(cap), Y = new Float64Array(cap), Z = new Float32Array(cap), C = new Uint8Array(cap);
  const push = (xi, yi, zi, cls) => {
    if (n === cap) {
      cap *= 2;
      const grow = (A, T) => { const B = new T(cap); B.set(A); return B; };
      X = grow(X, Float64Array); Y = grow(Y, Float64Array); Z = grow(Z, Float32Array); C = grow(C, Uint8Array);
    }
    X[n] = xi * sx + ox; Y[n] = yi * sy + oy; Z[n] = zi * sz + oz; C[n] = cls; n++;
  };
  const yieldEvery = 250000;

  if (!h.compressed) {
    const dv = new DataView(arrayBuffer);
    for (let i = 0, o = h.offsetToPoints; i < h.count; i++, o += h.recordLength) {
      const xi = dv.getInt32(o, true), yi = dv.getInt32(o + 4, true);
      if (xi >= ixmin && xi <= ixmax && yi >= iymin && yi <= iymax)
        push(xi, yi, dv.getInt32(o + 8, true), dv.getUint8(o + classOffset) & classMask);
      if (i % yieldEvery === 0) { onProgress(i / h.count); await new Promise((r) => setTimeout(r, 0)); }
    }
  } else {
    const L = await lazFactory();
    const bytes = new Uint8Array(arrayBuffer);
    const filePtr = L._malloc(bytes.length);
    const pointPtr = L._malloc(h.recordLength);
    const laszip = new L.LASZip();
    try {
      L.HEAPU8.set(bytes, filePtr);
      laszip.open(filePtr, bytes.length);
      const count = laszip.getCount();
      for (let i = 0; i < count; i++) {
        laszip.getPoint(pointPtr);
        const dv = new DataView(L.HEAPU8.buffer, pointPtr, h.recordLength); // heap can grow: re-read buffer each time
        const xi = dv.getInt32(0, true), yi = dv.getInt32(4, true);
        if (xi >= ixmin && xi <= ixmax && yi >= iymin && yi <= iymax)
          push(xi, yi, dv.getInt32(8, true), dv.getUint8(classOffset) & classMask);
        if (i % yieldEvery === 0) { onProgress(i / count); await new Promise((r) => setTimeout(r, 0)); }
      }
    } finally {
      laszip.delete(); L._free(pointPtr); L._free(filePtr);
    }
  }
  onProgress(1);
  return { header: h, n, x: X.subarray(0, n), y: Y.subarray(0, n), z: Z.subarray(0, n), c: C.subarray(0, n) };
}
