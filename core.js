// Context Builder core v2 - shared logic for the web app (testable in Node).
// Projection (GDA2020 MGA), terrain (NSW DEM), OSM/NSW parsing, height rules,
// roads/rail incl. tunnels and bridges, and .3dm writing with rhino3dm.

export const SETTINGS = {
  MGA_ZONE: 56,
  OFFSET_ROUND_M: 100,
  STOREY_HEIGHT_M: 3.2,
  FALLBACK_LEVELS: 2,
  TREE_CROWN_DIAMETER_M: 6,
  LANE_WIDTH_M: 3.3,
  TERRAIN_MESH_STEP_M: 3,      // terrain mesh resolution (interpolated from DEM)
  DRAPE_STEP_M: 3,             // curves are densified to this before draping
  BUILDING_EMBED_M: 0.3,       // buildings start this far below lowest ground
  TUNNEL_DEPTH_PER_LAYER_M: 12,// tunnel centre depth below smoothed ground, per OSM layer
  TUNNEL_MIN_DEPTH_M: 10,
  RAIL_TUNNEL_RADIUS_M: 3.5,
  ROAD_TUNNEL_EXTRA_M: 1.0,    // road tunnel radius = width/2 + this
  BRIDGE_CLEARANCE_M: 6,       // fallback deck height above ground per bridge layer
  TRACK_WIDTH_M: 3.2,          // at-grade rail corridor width per track
  LOT_FILL_FRONT_SETBACK_M: 3, // lot-based estimates start this far back from the road edge
  LOT_FILL_DEPTH_M: 18,        // ...and stop this far back from the road edge
  LOT_FILL_LEVELS: 2,
};

export const DEFAULT_LEVELS = {
  house: 2, detached: 2, semidetached_house: 2, terrace: 2, residential: 2,
  garage: 1, garages: 1, shed: 1, roof: 1, carport: 1, apartments: 4,
  commercial: 3, retail: 2, office: 5, industrial: 2, warehouse: 2,
  school: 2, church: 2, hospital: 4, university: 4, hotel: 6,
};
export const ROAD_WIDTHS = {
  motorway: 14, trunk: 12, primary: 11, secondary: 9.5, tertiary: 8,
  unclassified: 6.5, residential: 7, living_street: 5.5, service: 4,
  motorway_link: 6, trunk_link: 6, primary_link: 6, secondary_link: 6,
  tertiary_link: 5.5, busway: 7, road: 6.5,
};
export const PATH_WIDTHS = {
  footway: 2, pedestrian: 4, path: 1.5, cycleway: 2, steps: 1.5, bridleway: 2, track: 3,
};
export const RAIL_TYPES = new Set(["rail", "light_rail", "tram", "subway", "narrow_gauge", "monorail", "funicular"]);

export const LAYERS = [
  ["Context", [0, 0, 0]],
  ["Context::Site", [220, 40, 40]],
  ["Context::Terrain", [205, 200, 185]],
  ["Context::Buildings", [120, 120, 120]],
  ["Context::Buildings::Height tagged", [120, 120, 120]],
  ["Context::Buildings::Height from levels", [160, 160, 160]],
  ["Context::Buildings::Height estimated", [230, 150, 60]],
  ["Context::Buildings::NSW footprint, height estimated", [215, 120, 70]],
  ["Context::Buildings::Overture footprint (aerial ML), height estimated", [200, 150, 105]],
  ["Context::Buildings::Lot-based estimate (no footprint data)", [235, 190, 120]],
  ["Context::Buildings::Parts (3D detail)", [140, 140, 150]],
  ["Context::Buildings::Outlines replaced by parts", [200, 200, 200]],
  ["Context::Roads", [90, 90, 90]],
  ["Context::Roads::Centrelines", [180, 180, 180]],
  ["Context::Roads::Kerb lines", [70, 70, 70]],
  ["Context::Roads::Road surface", [110, 110, 110]],
  ["Context::Roads::Footpaths", [150, 130, 100]],
  ["Context::Roads::Footpath surface", [196, 188, 172]],
  ["Context::Roads::Bridges", [95, 95, 105]],
  ["Context::Roads::Tunnels", [120, 120, 170]],
  ["Context::Rail", [110, 60, 60]],
  ["Context::Rail::Centrelines", [110, 60, 60]],
  ["Context::Rail::At grade", [140, 110, 95]],
  ["Context::Rail::Bridges", [120, 80, 70]],
  ["Context::Rail::Tunnels", [170, 80, 80]],
  ["Context::Trees", [80, 150, 80]],
  ["Context::Lots", [60, 110, 200]],
  ["Context::Lots::Cadastre", [60, 110, 200]],
  ["Context::Lots::Site lot", [220, 40, 40]],
];
export const HIDDEN_LAYERS = new Set(["Context::Buildings::Outlines replaced by parts", "Context::Roads::Centrelines", "Context::Rail::Centrelines"]);

// ---------------------------------------------------------------- projection
const GRS = (() => {
  const a = 6378137.0, f = 1 / 298.257222101, n = f / (2 - f);
  return {
    e: Math.sqrt(f * (2 - f)), k0: 0.9996,
    A: a / (1 + n) * (1 + n ** 2 / 4 + n ** 4 / 64),
    al: [n / 2 - 2 * n ** 2 / 3 + 5 * n ** 3 / 16 + 41 * n ** 4 / 180,
      13 * n ** 2 / 48 - 3 * n ** 3 / 5 + 557 * n ** 4 / 1440,
      61 * n ** 3 / 240 - 103 * n ** 4 / 140,
      49561 * n ** 4 / 161280],
    be: [n / 2 - 2 * n ** 2 / 3 + 37 * n ** 3 / 96 - n ** 4 / 360,
      n ** 2 / 48 + n ** 3 / 15 - 437 * n ** 4 / 1440,
      17 * n ** 3 / 480 - 37 * n ** 4 / 840,
      4397 * n ** 4 / 161280],
  };
})();

export function llToMga(lat, lon, zone = SETTINGS.MGA_ZONE) {
  const { e, k0, A, al } = GRS;
  const lon0 = (zone * 6 - 183) * Math.PI / 180;
  const phi = lat * Math.PI / 180, lam = lon * Math.PI / 180 - lon0;
  const t = Math.sinh(Math.atanh(Math.sin(phi)) - e * Math.atanh(e * Math.sin(phi)));
  const xi_ = Math.atan2(t, Math.cos(lam));
  const eta_ = Math.atanh(Math.sin(lam) / Math.sqrt(1 + t * t));
  let xi = xi_, eta = eta_;
  for (let j = 1; j <= 4; j++) {
    xi += al[j - 1] * Math.sin(2 * j * xi_) * Math.cosh(2 * j * eta_);
    eta += al[j - 1] * Math.cos(2 * j * xi_) * Math.sinh(2 * j * eta_);
  }
  return [500000 + k0 * A * eta, 10000000 + k0 * A * xi];
}

export function mgaToLl(E, N, zone = SETTINGS.MGA_ZONE) {
  const { e, k0, A, be } = GRS;
  const lon0 = (zone * 6 - 183) * Math.PI / 180;
  const xi = (N - 10000000) / (k0 * A), eta = (E - 500000) / (k0 * A);
  let xi_ = xi, eta_ = eta;
  for (let j = 1; j <= 4; j++) {
    xi_ -= be[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
    eta_ -= be[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
  }
  const tp = Math.sin(xi_) / Math.sqrt(Math.sinh(eta_) ** 2 + Math.cos(xi_) ** 2);
  let t = tp;
  for (let i = 0; i < 8; i++) { // Newton for t = tan(phi)
    const s = Math.sinh(e * Math.atanh(e * t / Math.sqrt(1 + t * t)));
    const tp_ = t * Math.sqrt(1 + s * s) - s * Math.sqrt(1 + t * t);
    const dt = (tp - tp_) / Math.sqrt(1 + tp_ * tp_) * (1 + (1 - e * e) * t * t) / ((1 - e * e) * Math.sqrt(1 + t * t));
    t += dt;
    if (Math.abs(dt) < 1e-14) break;
  }
  const lam = Math.atan2(Math.sinh(eta_), Math.cos(xi_));
  return [Math.atan(t) * 180 / Math.PI, (lam + lon0) * 180 / Math.PI];
}

// ------------------------------------------------------------------ terrain
export function terrainSamplePlan(site, radius) {
  const [E, N] = llToMga(site.lat, site.lon);
  const half = radius * 1.3;
  const step = Math.max(8, Math.ceil((2 * half) / 120));
  const n = Math.ceil((2 * half) / step) + 1;
  const e0 = E - half, n0 = N - half, points = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const [la, lo] = mgaToLl(e0 + i * step, n0 + j * step);
    points.push([lo, la]);
  }
  return { e0, n0, step, nx: n, ny: n, points };
}

// Terrain grid (same shape as makeTerrain's) from the LiDAR ground points (class 2), 2 m cells, MGA coordinates.
export function terrainFromCloud(cloud, step = 2) {
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (let i = 0; i < cloud.n; i++) if (cloud.c[i] === 2) {
    const x = cloud.x[i], y = cloud.y[i];
    if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y;
  }
  if (!Number.isFinite(minx)) return null;
  const nx = Math.ceil((maxx - minx) / step) + 1, ny = Math.ceil((maxy - miny) / step) + 1;
  const sum = new Float64Array(nx * ny), cnt = new Uint32Array(nx * ny);
  for (let i = 0; i < cloud.n; i++) if (cloud.c[i] === 2) {
    const k = Math.round((cloud.y[i] - miny) / step) * nx + Math.round((cloud.x[i] - minx) / step);
    sum[k] += cloud.z[i]; cnt[k]++;
  }
  const values = Array.from({ length: nx * ny }, (_, k) => (cnt[k] ? sum[k] / cnt[k] : null));
  const t = makeTerrain({ e0: minx, n0: miny, step, nx, ny }, values);
  if (t) t.source = "LiDAR ground (2 m)";
  return t;
}

export function makeTerrain(plan, values) {
  const { nx, ny } = plan;
  const z = values.map((v) => (v == null || !Number.isFinite(v) ? null : v));
  if (z.filter((v) => v != null).length < 4) return null;
  for (let pass = 0; pass < 60 && z.includes(null); pass++) {
    const copy = z.slice();
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      if (copy[k] != null) continue;
      let s = 0, c = 0;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ii = i + di, jj = j + dj;
        if (ii >= 0 && jj >= 0 && ii < nx && jj < ny && copy[jj * nx + ii] != null) { s += copy[jj * nx + ii]; c++; }
      }
      if (c) z[k] = s / c;
    }
  }
  return { e0: plan.e0, n0: plan.n0, step: plan.step, nx, ny, z: z.map((v) => v ?? 0) };
}

// ------------------------------------------------------------------- parsing
export function parseLength(v) {
  if (v == null) return null;
  const s = String(v).trim().toLowerCase().replace(",", ".");
  const m = s.match(/^([0-9]*\.?[0-9]+)\s*(m|metres|meters|ft|')?$/);
  if (!m) return null;
  let x = parseFloat(m[1]);
  if (m[2] === "ft" || m[2] === "'") x *= 0.3048;
  return x;
}
export function parseNumber(v) {
  if (v == null) return null;
  const x = parseFloat(String(v).split(";")[0]);
  return Number.isFinite(x) ? x : null;
}

export function buildingHeights(tags) {
  const S = SETTINGS.STOREY_HEIGHT_M;
  let base = parseLength(tags.min_height);
  if (base == null) {
    const ml = parseNumber(tags["building:min_level"]);
    base = ml != null ? ml * S : 0;
  }
  const h = parseLength(tags.height) ?? parseLength(tags["building:height"]);
  if (h != null && h > base) return { base, top: h, source: "Tagged" };
  const lv = parseNumber(tags["building:levels"]);
  if (lv != null && lv > 0) {
    const rl = parseNumber(tags["roof:levels"]) || 0;
    const top = (lv + 0.5 * rl) * S;
    if (top > base) return { base, top, source: "FromLevels" };
  }
  const type = tags.building || tags["building:part"] || "yes";
  const levels = DEFAULT_LEVELS[type] ?? SETTINGS.FALLBACK_LEVELS;
  return { base, top: Math.max(levels * S, base + S), source: "Estimated" };
}

export function roadWidth(tags) {
  const hw = tags.highway;
  const w = parseLength(tags.width) ?? parseLength(tags.est_width);
  if (hw in PATH_WIDTHS) return { width: w || PATH_WIDTHS[hw], kind: "path" };
  if (hw in ROAD_WIDTHS) {
    if (w) return { width: w, kind: "road" };
    const lanes = parseNumber(tags.lanes);
    if (lanes > 0) return { width: Math.max(lanes * SETTINGS.LANE_WIDTH_M, 3), kind: "road" };
    return { width: ROAD_WIDTHS[hw], kind: "road" };
  }
  return { width: null, kind: null };
}

// "tunnel" | "bridge" | "ground"
export function verticalKind(tags) {
  const layer = parseNumber(tags.layer) || 0;
  if ((tags.tunnel && tags.tunnel !== "no" && tags.tunnel !== "culvert") ||
      tags.location === "underground" || (tags.railway === "subway" && layer < 0)) return "tunnel";
  if ((tags.bridge && tags.bridge !== "no") || tags.man_made === "bridge") return "bridge";
  return "ground";
}

// ------------------------------------------------------------------ geometry
export function dedupe(pts, tol = 0.01) {
  const out = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > tol) out.push(p);
  }
  return out;
}
export function signedArea(ring) {
  let s = 0;
  for (let i = 0; i < ring.length - 1; i++) s += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return s / 2;
}
export function cleanRing(pts) {
  let r = dedupe(pts);
  if (r.length < 3) return null;
  const a = r[0], b = r[r.length - 1];
  if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 0.01) r.push([a[0], a[1]]);
  else r[r.length - 1] = [a[0], a[1]];
  if (r.length < 4) return null;
  const A = signedArea(r);
  if (Math.abs(A) < 0.5) return null;
  if (A < 0) r.reverse();
  return r;
}
export function pointInRing(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export function centroid(ring) {
  let cx = 0, cy = 0, A = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const c = ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
    A += c; cx += (ring[i][0] + ring[i + 1][0]) * c; cy += (ring[i][1] + ring[i + 1][1]) * c;
  }
  if (Math.abs(A) < 1e-9) return ring[0];
  return [cx / (3 * A), cy / (3 * A)];
}
export function densify(pts, step) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(L / step));
    for (let k = 1; k <= n; k++) out.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
  }
  return out;
}
export function offsetPolyline(pts, d) {
  const nseg = pts.length - 1, out = [];
  if (nseg < 1) return out;
  const N = [];
  for (let i = 0; i < nseg; i++) {
    const dx = pts[i + 1][0] - pts[i][0], dy = pts[i + 1][1] - pts[i][1];
    const L = Math.hypot(dx, dy) || 1e-9;
    N.push([-dy / L, dx / L]);
  }
  pts.forEach((p, i) => {
    if (i === 0 || i === nseg) {
      const n = N[i === 0 ? 0 : nseg - 1];
      out.push([p[0] + n[0] * d, p[1] + n[1] * d]);
    } else {
      const n1 = N[i - 1], n2 = N[i];
      let mx = n1[0] + n2[0], my = n1[1] + n2[1], ml = Math.hypot(mx, my);
      if (ml < 1e-6) { mx = n1[0]; my = n1[1]; ml = 1; }
      mx /= ml; my /= ml;
      const s = d / Math.max(mx * n1[0] + my * n1[1], 0.35);
      out.push([p[0] + mx * s, p[1] + my * s]);
    }
  });
  return out;
}
const snap = (p) => [Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100];
// robust union: snapped coordinates; if the whole set fails, merge in groups and skip any group that still fails
export function safeUnion(union, polys, warnings) {
  if (!polys.length) return [];
  try { return union(...polys); } catch (e) { /* fall through */ }
  const parts = [];
  for (let i = 0; i < polys.length; i += 40) {
    try { parts.push(union(...polys.slice(i, i + 40))); } catch (e) { warnings && warnings.push("some road pieces could not be merged"); }
  }
  let acc = [];
  for (const p of parts) {
    try { acc = acc.length ? union(acc, p) : p; } catch (e) { acc = acc.concat(p); }
  }
  return acc;
}
export function roadPolygons(pts, width) {
  const h = width / 2, polys = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const seg = [pts[i], pts[i + 1]];
    const L = offsetPolyline(seg, h), R = offsetPolyline(seg, -h);
    polys.push([[L[0], L[1], R[1], R[0], L[0]].map(snap)]);
  }
  for (let i = 1; i < pts.length - 1; i++) polys.push([octagon(pts[i], h).map(snap)]);
  return polys;
}
// strip between two offsets of a centreline on one side (side = +1 left, -1 right), as per-segment quads
export function stripPolygons(pts, d0, d1, side) {
  const polys = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const seg = [pts[i], pts[i + 1]];
    const A = offsetPolyline(seg, side * d0), B = offsetPolyline(seg, side * d1);
    const ring = [A[0], A[1], B[1], B[0], A[0]];
    polys.push([(signedArea(ring) < 0 ? ring.reverse() : ring).map(snap)]);
  }
  return polys;
}
function octagon(c, r) {
  const ring = [];
  for (let k = 0; k < 8; k++) {
    const a = Math.PI / 8 + k * Math.PI / 4;
    ring.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
  }
  ring.push(ring[0]);
  return ring;
}

// Mesh data: {v:[x,y,z,...], f:[[a,b,c(,d)], ...]}
function tubeMesh(path3, radius, sides = 12) {
  const v = [], f = [], n = path3.length;
  for (let i = 0; i < n; i++) {
    const a = path3[Math.max(0, i - 1)], b = path3[Math.min(n - 1, i + 1)];
    let tx = b[0] - a[0], ty = b[1] - a[1], tz = b[2] - a[2];
    const tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
    let sx = ty, sy = -tx;
    const sl = Math.hypot(sx, sy) || 1; sx /= sl; sy /= sl;
    const ux = sy * tz, uy = -sx * tz, uz = sx * ty - sy * tx;
    const p = path3[i];
    for (let k = 0; k < sides; k++) {
      const ang = (k / sides) * Math.PI * 2, c = Math.cos(ang), s = Math.sin(ang);
      v.push(p[0] + radius * (c * sx + s * ux), p[1] + radius * (c * sy + s * uy), p[2] + radius * (s * uz));
    }
  }
  for (let i = 0; i < n - 1; i++) for (let k = 0; k < sides; k++) {
    const k2 = (k + 1) % sides;
    f.push([i * sides + k, i * sides + k2, (i + 1) * sides + k2, (i + 1) * sides + k]);
  }
  return { v, f };
}
function ribbonMesh(path3, width) {
  const v = [], f = [], h = width / 2;
  const pts2 = path3.map((p) => [p[0], p[1]]);
  const L = offsetPolyline(pts2, h), R = offsetPolyline(pts2, -h);
  for (let i = 0; i < path3.length; i++) v.push(L[i][0], L[i][1], path3[i][2], R[i][0], R[i][1], path3[i][2]);
  for (let i = 0; i < path3.length - 1; i++) f.push([2 * i, 2 * i + 1, 2 * i + 3, 2 * i + 2]);
  return { v, f };
}
// closed deck slab along a 3D path: top at the path, given width and thickness
function slabMesh(path3, width, thick) {
  const top = ribbonMesh(path3, width), n = path3.length, v = top.v.slice(), f = [];
  for (let i = 0; i < 2 * n; i++) v.push(top.v[3 * i], top.v[3 * i + 1], top.v[3 * i + 2] - thick);
  const B = 2 * n;
  for (let i = 0; i < n - 1; i++) {
    const L0 = 2 * i, R0 = 2 * i + 1, L1 = 2 * i + 2, R1 = 2 * i + 3;
    f.push([L0, R0, R1, L1]);                          // top
    f.push([B + L0, B + L1, B + R1, B + R0]);          // bottom
    f.push([L0, L1, B + L1, B + L0]);                  // left side
    f.push([R0, B + R0, B + R1, R1]);                  // right side
  }
  f.push([0, B + 0, B + 1, 1]);                        // start cap
  const e = 2 * (n - 1); f.push([e, e + 1, B + e + 1, B + e]);  // end cap
  return { v, f };
}
function smooth(values, win) {
  return values.map((_, i) => {
    let s = 0, c = 0;
    for (let k = Math.max(0, i - win); k <= Math.min(values.length - 1, i + win); k++) { s += values[k]; c++; }
    return s / c;
  });
}

// ---------------------------------------------------------------- processing
// osm: Overpass JSON; cad: NSW cadastre ArcGIS JSON (outSR 4326) or null;
// terrain: makeTerrain() result or null; nswb: NSW Building_Large ArcGIS JSON or null
// site: {lat, lon, label}; opts: {mode, radius}; libs: {union, earcut}
export function processData(osm, cad, site, opts, libs, terrain = null, nswb = null, ovt = null) {
  const S = SETTINGS;
  const [siteE, siteN] = llToMga(site.lat, site.lon);
  let baseE = 0, baseN = 0;
  if (opts.mode !== "TrueMGA") {
    baseE = Math.floor(siteE / S.OFFSET_ROUND_M) * S.OFFSET_ROUND_M;
    baseN = Math.floor(siteN / S.OFFSET_ROUND_M) * S.OFFSET_ROUND_M;
  }
  const P = (lat, lon) => { const [e, n] = llToMga(lat, lon); return [e - baseE, n - baseN]; };
  const zAt = terrain ? makeZAt(terrain, baseE, baseN) : () => 0;
  const drape = (pts, lift = 0.05) => densify(pts, S.DRAPE_STEP_M).map((p) => [p[0], p[1], zAt(p[0], p[1]) + lift]);
  const sitePt = P(site.lat, site.lon);
  const sitePts = (site.points && site.points.length ? site.points : [[site.lat, site.lon]]).map(([la, lo]) => P(la, lo));
  const elements = (osm && osm.elements) || [];
  const model = {
    meta: { siteE, siteN, baseE, baseN, mode: opts.mode, label: site.label, site: sitePt, zone: S.MGA_ZONE,
      siteZ: zAt(sitePt[0], sitePt[1]), hasTerrain: !!terrain },
    buildings: [], centrelines: [], paths: [], railLines: [], kerbs: [], meshes: [], trees: [], lots: [],
    stats: { Tagged: 0, FromLevels: 0, Estimated: 0, NSW: 0, Ovt: 0, Lot: 0, parts: 0, roads: 0, paths: 0, rail: 0, tunnels: 0, bridges: 0, trees: 0, lots: 0 },
    siteLot: null, warnings: [],
  };
  const addMesh = (layer, mesh, attrs = {}) => { if (mesh && mesh.f.length) model.meshes.push({ layer, mesh, attrs }); };

  // ---- buildings
  const outlines = [], parts = [];
  for (const el of elements) {
    const t = el.tags || {};
    if (el.type === "way" && el.geometry && (t.building || t["building:part"])) {
      const ring = cleanRing(el.geometry.map((g) => P(g.lat, g.lon)));
      if (!ring) continue;
      (t["building:part"] && !t.building ? parts : outlines).push({ ring, tags: t, id: `way/${el.id}` });
    } else if (el.type === "relation" && t.building) {
      for (const ring of joinOuterRings(el.members || [], P)) outlines.push({ ring, tags: t, id: `relation/${el.id}` });
    }
  }
  const place = (ring, h) => {
    const c = centroid(ring), gC = zAt(c[0], c[1]);
    const gMin = Math.min(gC, ...ring.map((p) => zAt(p[0], p[1])));
    const z0 = h.base > 0 ? gC + h.base : gMin - (terrain ? S.BUILDING_EMBED_M : 0);
    return { z0, z1: gC + h.top, ground: gC };
  };
  const partCentres = parts.map((p) => centroid(p.ring));
  for (const p of parts) {
    const h = buildingHeights(p.tags), z = place(p.ring, h);
    model.buildings.push({ ring: p.ring, ...z, source: h.source, layer: "Context::Buildings::Parts (3D detail)", attrs: bAttrs(p, h, z) });
    model.stats.parts++;
  }
  const layerFor = { Tagged: "Context::Buildings::Height tagged", FromLevels: "Context::Buildings::Height from levels", Estimated: "Context::Buildings::Height estimated" };
  for (const o of outlines) {
    const h = buildingHeights(o.tags), z = place(o.ring, h);
    const hasParts = partCentres.some((c) => pointInRing(c, o.ring));
    model.buildings.push({ ring: o.ring, ...z, source: h.source, hasParts,
      layer: hasParts ? "Context::Buildings::Outlines replaced by parts" : layerFor[h.source], attrs: bAttrs(o, h, z) });
    if (!hasParts) model.stats[h.source]++;
  }
  if (nswb && Array.isArray(nswb.features)) {
    const osmRings = outlines.map((o) => o.ring), osmC = osmRings.map(centroid);
    for (const f of nswb.features) {
      for (const r of (f.geometry && f.geometry.rings) || []) {
        const raw = r.map(([x, y]) => P(y, x));
        // ArcGIS: outer rings are clockwise, holes anticlockwise - holes are not buildings
        if (signedArea(raw.concat([raw[0]])) > 0) continue;
        const ring = cleanRing(raw);
        if (!ring) continue;
        const area = Math.abs(signedArea(ring));
        if (area < 20 || area > 40000) continue; // skip slivers and area features (e.g. whole urban areas)
        const c = centroid(ring);
        if (osmRings.some((o) => pointInRing(c, o)) || osmC.some((oc) => pointInRing(oc, ring))) continue;
        const h = { base: 0, top: S.FALLBACK_LEVELS * S.STOREY_HEIGHT_M, source: "Estimated" };
        const z = place(ring, h);
        model.buildings.push({ ring, ...z, source: "NSW", layer: "Context::Buildings::NSW footprint, height estimated",
          attrs: { source: "NSW Spatial Services topographic (Building_Large)", name: (f.attributes || {}).generalname,
            height_m: r2(h.top), height_source: "Estimated", ground_rl: r2(z.ground), top_rl: r2(z.z1) } });
        model.stats.NSW++;
      }
    }
  }

  // ---- Overture Maps footprints (Microsoft / Google / Esri aerial ML) where OSM and NSW have nothing
  if (Array.isArray(ovt) && ovt.length) {
    const have = model.buildings.map((b) => ({ ring: b.ring, c: centroid(b.ring) }));
    for (const f of ovt) {
      if (f.dataset === "OpenStreetMap" || f.is_underground) continue;      // OSM ones are already in the model
      const g = f.geometry; if (!g) continue;
      const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
      for (const poly of polys) {
        const ring = cleanRing(poly[0].map(([x, y]) => P(y, x)));
        if (!ring) continue;
        const area = Math.abs(signedArea(ring));
        if (area < 12 || area > 60000) continue;
        const c = centroid(ring);
        if (have.some((h) => pointInRing(c, h.ring) || pointInRing(h.c, ring))) continue;
        const S = SETTINGS.STOREY_HEIGHT_M;
        const h = f.height > 0 ? { base: f.min_height || 0, top: f.height, source: "Tagged" }
          : f.num_floors > 0 ? { base: 0, top: f.num_floors * S, source: "FromLevels" }
          : { base: 0, top: SETTINGS.FALLBACK_LEVELS * S, source: "Estimated" };
        const z = place(ring, h);
        model.buildings.push({ ring, ...z, source: "Ovt", layer: "Context::Buildings::Overture footprint (aerial ML), height estimated",
          attrs: { source: `Overture Maps (${f.dataset})`, overture_id: f.id, height_m: r2(h.top), height_source: h.source,
            roof_shape: f.roof_shape, ground_rl: r2(z.ground), top_rl: r2(z.z1) } });
        have.push({ ring, c });
        model.stats.Ovt++;
      }
    }
  }

  // ---- bridge spans: join bridge pieces that share ends, so decks are continuous
  const bridgeEndZ = (() => {
    const key = (p) => `${Math.round(p[0] * 2)},${Math.round(p[1] * 2)}`;
    const ways = [];
    for (const el of elements) {
      const t = el.tags || {};
      if (el.type !== "way" || !el.geometry || verticalKind(t) !== "bridge" || !(t.highway || (t.railway && RAIL_TYPES.has(t.railway)))) continue;
      const pts = el.geometry.map((g) => P(g.lat, g.lon));
      ways.push([pts[0], pts[pts.length - 1]]);
    }
    const deg = new Map(), adj = new Map(), pos = new Map();
    for (const [a, b] of ways) for (const [p, q] of [[a, b], [b, a]]) {
      const k = key(p); pos.set(k, p); deg.set(k, (deg.get(k) || 0) + 1);
      if (!adj.has(k)) adj.set(k, new Set()); adj.get(k).add(key(q));
    }
    const comp = new Map();
    for (const k of adj.keys()) {
      if (comp.has(k)) continue;
      const members = [], stack = [k]; comp.set(k, members);
      while (stack.length) { const c = stack.pop(); members.push(c); for (const n of adj.get(c)) if (!comp.has(n)) { comp.set(n, members); stack.push(n); } }
    }
    return (p, zg) => {
      const k = key(p);
      if (!deg.has(k) || deg.get(k) < 2) return zg;                       // a true end: use the ground there
      const outer = comp.get(k).filter((m) => deg.get(m) === 1).map((m) => pos.get(m));
      if (outer.length < 2) return zg;
      const near = outer.map((o) => [Math.hypot(o[0] - p[0], o[1] - p[1]), zAt(o[0], o[1])]).sort((x, y) => x[0] - y[0]).slice(0, 2);
      const [[da, za], [db, zb]] = near;
      return (za * db + zb * da) / ((da + db) || 1);                       // interpolate between the span's real ends
    };
  })();

  // ---- bridges first: deck heights, so everything on a bridge (road surface, kerbs, footpaths) sits on the deck
  const bridges = [];
  for (const el of elements) {
    const t = el.tags || {};
    if (el.type !== "way" || !el.geometry || verticalKind(t) !== "bridge") continue;
    const isRail = t.railway && RAIL_TYPES.has(t.railway);
    if (!t.highway && !isRail) continue;
    const pts = dedupe(el.geometry.map((g) => P(g.lat, g.lon)));
    if (pts.length < 2) continue;
    const layerN = parseNumber(t.layer) || 1;
    const w = t.highway ? (roadWidth(t).width || 4) : S.TRACK_WIDTH_M * (parseNumber(t.tracks) || 1) + 1;
    bridges.push({ path: bridgePath(pts, layerN, zAt, bridgeEndZ), half: w / 2 + 3, id: el.id });
  }
  // deck height at (x, y) if it lies on a bridge, else ground
  const deckZ = (x, y) => {
    let best = null, bd = Infinity;
    for (const b of bridges) {
      const p = b.path;
      for (let i = 0; i < p.length - 1; i++) {
        const ax = p[i][0], ay = p[i][1], vx = p[i + 1][0] - ax, vy = p[i + 1][1] - ay, L2 = vx * vx + vy * vy || 1e-9;
        const t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / L2));
        const d = Math.hypot(x - ax - vx * t, y - ay - vy * t);
        if (d < b.half && d < bd) { bd = d; best = p[i][2] + (p[i + 1][2] - p[i][2]) * t; }
      }
    }
    return best;
  };
  const surfZ = bridges.length ? (x, y) => { const d = deckZ(x, y); return d == null ? zAt(x, y) : Math.max(d, zAt(x, y)); } : zAt;
  const drapeS = (pts, lift = 0.05) => densify(pts, S.DRAPE_STEP_M).map((p) => [p[0], p[1], surfZ(p[0], p[1]) + lift]);

  // ---- roads, paths, rail
  const roadPolys = [], roadAxes = [], walkPolys = [];
  const SIDEWALK_ROADS = new Set(["primary", "secondary", "tertiary", "residential", "unclassified", "primary_link", "secondary_link", "tertiary_link", "road"]);
  for (const el of elements) {
    const t = el.tags || {};
    if (el.type !== "way" || !el.geometry) continue;
    // paved areas mapped as shapes
    if ((t.highway && t.area === "yes") || t["area:highway"]) {
      const ring = cleanRing(el.geometry.map((g) => P(g.lat, g.lon)));
      if (ring) (/^(pedestrian|footway|path|cycleway|steps)$/.test(t.highway || t["area:highway"]) ? walkPolys : roadPolys).push([ring.map(snap)]);
      continue;
    }
    const isRoad = !!t.highway, isRail = t.railway && RAIL_TYPES.has(t.railway);
    if (!isRoad && !isRail) continue;
    const pts = dedupe(el.geometry.map((g) => P(g.lat, g.lon)));
    if (pts.length < 2) continue;
    const vk = verticalKind(t);
    const layerN = parseNumber(t.layer) || (vk === "tunnel" ? -1 : vk === "bridge" ? 1 : 0);
    const id = `way/${el.id}`;

    if (isRoad) {
      const { width, kind } = roadWidth(t);
      if (!kind) continue;
      const attrs = { osm_id: id, highway: t.highway, name: t.name, width_m: r2(width), level: vk };
      if (vk === "tunnel") {
        if (kind !== "road") continue; // skip underground walkways
        addMesh("Context::Roads::Tunnels", tubeMesh(tunnelPath(pts, layerN, zAt), width / 2 + S.ROAD_TUNNEL_EXTRA_M),
          { ...attrs, note: "tunnel depth approximate" });
        model.stats.tunnels++;
        continue;
      }
      if (vk === "bridge") {
        const b = bridges.find((q) => q.id === el.id);
        if (b) addMesh("Context::Roads::Bridges", slabMesh(b.path, width + 1, 1.2), { ...attrs, note: "deck slab, approximate" });
        model.stats.bridges++;
      }
      if (kind === "road") {
        model.centrelines.push({ pts3: drapeS(pts), attrs });
        roadPolys.push(...roadPolygons(pts, width));
        roadAxes.push({ pts, width });
        if (vk !== "bridge") model.stats.roads++;
        // footpaths along the street (tagged, or assumed on urban streets unless tagged none / drawn separately)
        const sw = t.sidewalk || t["sidewalk:both"] || "";
        const left = t["sidewalk:left"], right = t["sidewalk:right"];
        let sides = [];
        if (/^(both|yes)$/.test(sw) || (left === "yes" && right === "yes")) sides = [1, -1];
        else if (sw === "left" || left === "yes") sides = [1];
        else if (sw === "right" || right === "yes") sides = [-1];
        else if (!sw && !left && !right && SIDEWALK_ROADS.has(t.highway)) sides = [1, -1];
        const swW = parseLength(t["sidewalk:width"]) || 2.0;
        for (const sd of sides) walkPolys.push(...stripPolygons(pts, width / 2, width / 2 + swW, sd));
      } else {
        model.paths.push({ pts3: drapeS(pts, 0.1), attrs });
        walkPolys.push(...roadPolygons(pts, width));
        model.stats.paths++;
      }
    } else {
      const tracks = parseNumber(t.tracks) || 1;
      const attrs = { osm_id: id, railway: t.railway, name: t.name, level: vk, tracks };
      model.stats.rail++;
      let path;
      if (vk === "tunnel") {
        path = tunnelPath(pts, layerN, zAt);
        addMesh("Context::Rail::Tunnels", tubeMesh(path, S.RAIL_TUNNEL_RADIUS_M * (tracks > 1 ? 1.5 : 1)),
          { ...attrs, note: "tunnel depth approximate" });
        model.stats.tunnels++;
      } else if (vk === "bridge") {
        const b = bridges.find((q) => q.id === el.id);
        path = b ? b.path : bridgePath(pts, layerN, zAt, bridgeEndZ);
        addMesh("Context::Rail::Bridges", slabMesh(path, S.TRACK_WIDTH_M * tracks + 1, 1.2), attrs);
        model.stats.bridges++;
      } else {
        path = drape(pts, 0.15);
        addMesh("Context::Rail::At grade", ribbonMesh(path, S.TRACK_WIDTH_M * tracks), attrs);
      }
      model.railLines.push({ pts3: path, attrs });
    }
  }

  const roadMerged = libs && libs.union ? safeUnion(libs.union, roadPolys, model.warnings) : [];
  for (const poly of roadMerged) for (const r of poly) model.kerbs.push(drapeS(r, 0.08));
  // footpath surfaces: merged, minus the carriageway
  let walkMerged = libs && libs.union ? safeUnion(libs.union, walkPolys, model.warnings) : [];
  if (walkMerged.length && roadMerged.length && libs.difference) {
    try { walkMerged = libs.difference(walkMerged, roadMerged); } catch (e) { /* keep overlaps */ }
  }

  if (terrain) addMesh("Context::Terrain", terrainMesh(sitePt, opts.radius || 200, zAt), { source: terrain.source || "NSW 5 m DEM (AHD)" });
  if (libs && libs.earcut) {
    for (const poly of roadMerged) addMesh("Context::Roads::Road surface",
      drapedPolygonMesh(libs.earcut, poly, surfZ, terrain || bridges.length ? 4 : 1e9, terrain ? 0.06 : 0.02), { note: "approximate road surface" });
    for (const poly of walkMerged) addMesh("Context::Roads::Footpath surface",
      drapedPolygonMesh(libs.earcut, poly, surfZ, terrain || bridges.length ? 4 : 1e9, terrain ? 0.12 : 0.08), { note: "footpaths (tagged or assumed 2 m), approximate" });
  }

  // ---- trees
  for (const el of elements) {
    const t = el.tags || {};
    if (el.type === "node" && t.natural === "tree") {
      const pt = P(el.lat, el.lon), d = parseLength(t.diameter_crown) || S.TREE_CROWN_DIAMETER_M;
      model.trees.push({ pt: [pt[0], pt[1], zAt(pt[0], pt[1])], r: d / 2, h: parseLength(t.height),
        attrs: { osm_id: `node/${el.id}`, species: t.species || t["species:en"], height_m: t.height } });
      model.stats.trees++;
    }
  }

  // ---- cadastre
  if (cad && Array.isArray(cad.features)) {
    for (const f of cad.features) {
      const at = f.attributes || {};
      const label = at.lotidstring || at.planlabel || null;
      for (const r of (f.geometry && f.geometry.rings) || []) {
        const ring = cleanRing(r.map(([x, y]) => P(y, x)));
        if (!ring) continue;
        const isSite = sitePts.some((sp) => pointInRing(sp, ring));
        model.lots.push({ ring, pts3: drape(ring, 0.12), isSite, attrs: { lot: label, cadid: at.cadid, plan: at.planlabel } });
        model.stats.lots++;
        if (isSite) model.siteLot = model.siteLot && model.siteLot !== label ? `${model.siteLot}, ${label}` : label;
      }
    }
  }
  // ---- lot-based estimates where no footprint exists (e.g. unmapped terraces)
  if (opts.fillFromLots && libs && libs.intersection && libs.difference && model.lots.length && roadAxes.length) {
    try { fillFromLots(model, roadAxes, opts.addrPts ? opts.addrPts.map(([la, lo]) => P(la, lo)) : null, libs, place); }
    catch (e) { model.warnings.push("Lot-based estimates failed: " + e.message); }
  }
  model.warnings = [...new Set(model.warnings)];
  return model;
}

function fillFromLots(model, roadAxes, addrPts, libs, place) {
  const S = SETTINGS;
  const near = [], far = [];
  for (const { pts, width } of roadAxes) {
    near.push(...roadPolygons(pts, width + 2 * S.LOT_FILL_FRONT_SETBACK_M));
    far.push(...roadPolygons(pts, width + 2 * S.LOT_FILL_DEPTH_M));
  }
  const nearU = safeUnion(libs.union, near), farU = safeUnion(libs.union, far);
  const bbox = (r) => r.reduce((b, p) => [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])], [Infinity, Infinity, -Infinity, -Infinity]);
  const existing = model.buildings.map((b) => ({ ring: b.ring, c: centroid(b.ring), bb: bbox(b.ring) }));
  const seen = new Set();
  for (const lot of model.lots) {
    const area = Math.abs(signedArea(lot.ring));
    if (area < 40 || area > (addrPts ? 2500 : 1200)) continue; // without address data, only typical house-lot sizes
    const key = centroid(lot.ring).map((v) => v.toFixed(1)).join(",");
    if (seen.has(key)) continue; seen.add(key);
    const lb = bbox(lot.ring), lc = centroid(lot.ring);
    const occupied = existing.some((e) => e.bb[0] < lb[2] && e.bb[2] > lb[0] && e.bb[1] < lb[3] && e.bb[3] > lb[1] &&
      (pointInRing(e.c, lot.ring) || pointInRing(lc, e.ring)));
    if (occupied) continue;
    if (addrPts && !addrPts.some((p) => p[0] >= lb[0] && p[0] <= lb[2] && p[1] >= lb[1] && p[1] <= lb[3] && pointInRing(p, lot.ring))) continue;
    let zone;
    try { zone = libs.difference(libs.intersection([lot.ring.map(snap)], farU), nearU); } catch (e) { continue; }
    for (const poly of zone) {
      const ring = cleanRing(poly[0]);
      if (!ring || Math.abs(signedArea(ring)) < 15) continue;
      const h = { base: 0, top: S.LOT_FILL_LEVELS * S.STOREY_HEIGHT_M, source: "Estimated" };
      const z = place(ring, h);
      model.buildings.push({ ring, ...z, source: "Lot", layer: "Context::Buildings::Lot-based estimate (no footprint data)",
        attrs: { source: "Estimated from NSW lot boundary and address point (no footprint data)", lot: lot.attrs.lot,
          height_m: r2(h.top), height_source: "Estimated", ground_rl: r2(z.ground), top_rl: r2(z.z1) } });
      model.stats.Lot = (model.stats.Lot || 0) + 1;
    }
  }
}

function makeZAt(T, baseE, baseN) {
  return (x, y) => {
    let fx = (x + baseE - T.e0) / T.step, fy = (y + baseN - T.n0) / T.step;
    fx = Math.min(Math.max(fx, 0), T.nx - 1.0001); fy = Math.min(Math.max(fy, 0), T.ny - 1.0001);
    const i = Math.floor(fx), j = Math.floor(fy), u = fx - i, w = fy - j;
    const z = (ii, jj) => T.z[jj * T.nx + ii];
    return (1 - u) * (1 - w) * z(i, j) + u * (1 - w) * z(i + 1, j) + (1 - u) * w * z(i, j + 1) + u * w * z(i + 1, j + 1);
  };
}

function tunnelPath(pts, layerN, zAt) {
  const S = SETTINGS, d = densify(pts, 10);
  const g = smooth(d.map((p) => zAt(p[0], p[1])), 8);
  const depth = Math.max(S.TUNNEL_MIN_DEPTH_M, Math.abs(Math.min(layerN, -1)) * S.TUNNEL_DEPTH_PER_LAYER_M);
  return d.map((p, i) => [p[0], p[1], g[i] - depth]);
}
// Bridges: the deck runs straight between the ground levels at its two ends (where it joins the
// road network), and is kept at least a little above the ground it crosses (cuttings, roads, creeks).
// Consecutive bridge ways that share an end are treated as one span so the deck is continuous.
function bridgePath(pts, layerN, zAt, endZ) {
  const d = densify(pts, 5);
  const zs = d.map((p) => zAt(p[0], p[1]));
  const z0 = endZ ? endZ(d[0], zs[0]) : zs[0], z1 = endZ ? endZ(d[d.length - 1], zs[zs.length - 1]) : zs[zs.length - 1];
  let total = 0; const acc = [0];
  for (let i = 1; i < d.length; i++) { total += Math.hypot(d[i][0] - d[i - 1][0], d[i][1] - d[i - 1][1]); acc.push(total); }
  return d.map((p, i) => {
    const t = total ? acc[i] / total : 0;
    return [p[0], p[1], Math.max(z0 + (z1 - z0) * t, zs[i] + 0.3) + 0.1];
  });
}

function terrainMesh(sitePt, radius, zAt) {
  const step = SETTINGS.TERRAIN_MESH_STEP_M, R = radius * 1.2;
  const n = Math.ceil((2 * R) / step) + 1;
  const x0 = sitePt[0] - R, y0 = sitePt[1] - R;
  const mesh = { v: [], f: [] }, idx = new Int32Array(n * n).fill(-1);
  const vert = (i, j) => {
    const k = j * n + i;
    if (idx[k] < 0) { const x = x0 + i * step, y = y0 + j * step; idx[k] = mesh.v.length / 3; mesh.v.push(x, y, zAt(x, y)); }
    return idx[k];
  };
  for (let j = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) {
    const cx = x0 + (i + 0.5) * step, cy = y0 + (j + 0.5) * step;
    if (Math.hypot(cx - sitePt[0], cy - sitePt[1]) > R) continue;
    mesh.f.push([vert(i, j), vert(i + 1, j), vert(i + 1, j + 1), vert(i, j + 1)]);
  }
  return mesh;
}

// Exact polygon (with holes) triangulated, then subdivided so it follows the terrain smoothly.
function drapedPolygonMesh(earcut, rings, zAt, maxEdge, lift) {
  const flat = [], holes = [];
  rings.forEach((r, i) => {
    const pts = densify(r, Math.min(maxEdge, 1e6)).slice(0, -1);
    if (i > 0) holes.push(flat.length / 2);
    for (const p of pts) flat.push(p[0], p[1]);
  });
  const tri = earcut(flat, holes.length ? holes : null);
  const xy = [];
  for (let i = 0; i < flat.length; i += 2) xy.push([flat[i], flat[i + 1]]);
  const mid = new Map();
  const midpoint = (a, b) => {
    const key = a < b ? a + "_" + b : b + "_" + a;
    if (!mid.has(key)) { mid.set(key, xy.length); xy.push([(xy[a][0] + xy[b][0]) / 2, (xy[a][1] + xy[b][1]) / 2]); }
    return mid.get(key);
  };
  const len = (a, b) => Math.hypot(xy[a][0] - xy[b][0], xy[a][1] - xy[b][1]);
  const out = [], stack = [];
  for (let i = 0; i < tri.length; i += 3) stack.push([tri[i], tri[i + 1], tri[i + 2], 0]);
  while (stack.length) {
    const [a, b, c, d] = stack.pop();
    const la = len(b, c), lb = len(c, a), lc = len(a, b), L = Math.max(la, lb, lc);
    if (L <= maxEdge || d > 14) { out.push([a, b, c]); continue; }
    if (L === lc) { const m = midpoint(a, b); stack.push([a, m, c, d + 1], [m, b, c, d + 1]); }
    else if (L === la) { const m = midpoint(b, c); stack.push([a, b, m, d + 1], [a, m, c, d + 1]); }
    else { const m = midpoint(c, a); stack.push([a, b, m, d + 1], [m, b, c, d + 1]); }
  }
  const v = [];
  for (const p of xy) v.push(p[0], p[1], zAt(p[0], p[1]) + lift);
  return { v, f: out };
}

function flatMeshData(earcut, rings, z) {
  const flat = [], holes = [];
  rings.forEach((r, i) => {
    if (i > 0) holes.push(flat.length / 2);
    for (const p of r.slice(0, -1)) flat.push(p[0], p[1]);
  });
  const tri = earcut(flat, holes.length ? holes : null);
  const v = [], f = [];
  for (let i = 0; i < flat.length; i += 2) v.push(flat[i], flat[i + 1], z);
  for (let i = 0; i < tri.length; i += 3) f.push([tri[i], tri[i + 1], tri[i + 2]]);
  return { v, f };
}

function bAttrs(rec, h, z) {
  const t = rec.tags;
  const addr = [t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" ");
  return { osm_id: rec.id, height_m: r2(h.top), base_m: r2(h.base), height_source: h.source,
    ground_rl: r2(z.ground), top_rl: r2(z.z1),
    building: t.building || t["building:part"], levels: t["building:levels"], name: t.name, address: addr || undefined };
}
const r2 = (x) => Math.round(x * 100) / 100;

function joinOuterRings(members, P) {
  const segs = members.filter((m) => m.role === "outer" && m.geometry).map((m) => m.geometry.map((g) => P(g.lat, g.lon)));
  const rings = [], tol = 0.05, eq = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < tol;
  while (segs.length) {
    let cur = segs.shift(), grew = true;
    while (!eq(cur[0], cur[cur.length - 1]) && grew) {
      grew = false;
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i], end = cur[cur.length - 1];
        if (eq(end, s[0])) cur = cur.concat(s.slice(1));
        else if (eq(end, s[s.length - 1])) cur = cur.concat(s.slice(0, -1).reverse());
        else continue;
        segs.splice(i, 1); grew = true; break;
      }
    }
    const ring = cleanRing(cur);
    if (ring && eq(cur[0], cur[cur.length - 1])) rings.push(ring);
  }
  return rings;
}

// ----------------------------------------------------------------- .3dm out
const V = (x, y, z) => ({ X: x, Y: y, Z: z });                     // rhino3dm 9 point form
const T = (o, k) => (typeof o[k] === "function" ? o[k]() : o[k]);   // tables: method (v8) or property (v9)

export function build3dm(rhino, model) {
  const doc = new rhino.File3dm();
  const settings = T(doc, "settings");
  settings.modelUnitSystem = rhino.UnitSystem.Meters;
  settings.modelAbsoluteTolerance = 0.001;
  const layers = T(doc, "layers"), objects = T(doc, "objects");

  const layerIndex = {}, layerId = {};
  for (const [path, [r, g, b]] of LAYERS) {
    const parts = path.split("::");
    const layer = new rhino.Layer();
    layer.name = parts[parts.length - 1];
    layer.color = { r, g, b, a: 255 };
    if (HIDDEN_LAYERS.has(path)) layer.isVisible = false;
    if (parts.length > 1) layer.parentLayerId = layerId[parts.slice(0, -1).join("::")];
    layers.add(layer);
    const idx = layers.count - 1;
    layerIndex[path] = idx;
    layerId[path] = layers.get(idx).id;
  }
  const attrs = (layer, user = {}) => {
    const a = new rhino.ObjectAttributes();
    a.layerIndex = layerIndex[layer];
    for (const [k, v] of Object.entries(user)) if (v != null && v !== "") a.setUserString(k, String(v));
    return a;
  };
  const curve3 = (pts3) => {
    const list = new rhino.Point3dList();
    for (const p of pts3) list.add(p[0], p[1], p[2] || 0);
    return new rhino.PolylineCurve(list);
  };

  for (const b of model.buildings) {
    let geom;
    if (b.mesh) {
      const mesh = toRhinoMesh(rhino, b.mesh);
      geom = (rhino.Brep.createFromMesh && rhino.Brep.createFromMesh(mesh, true)) || mesh;
    } else geom = rhino.Extrusion.create(curve3(b.ring.map((p) => [p[0], p[1], b.z0])), b.z1 - b.z0, true);
    if (geom) objects.add(geom, attrs(b.layer, b.attrs));
  }
  for (const c of model.centrelines) objects.add(curve3(c.pts3), attrs("Context::Roads::Centrelines", c.attrs));
  for (const c of model.paths) objects.add(curve3(c.pts3), attrs("Context::Roads::Footpaths", c.attrs));
  for (const c of model.railLines) objects.add(curve3(c.pts3), attrs("Context::Rail::Centrelines", c.attrs));
  for (const k of model.kerbs) objects.add(curve3(k), attrs("Context::Roads::Kerb lines", { note: "approximate kerb line" }));
  for (const m of model.meshes) {
    const mesh = toRhinoMesh(rhino, m.mesh);
    if (mesh) objects.add(mesh, attrs(m.layer, m.attrs));
  }
  for (const t of model.trees) {
    const a = attrs("Context::Trees", t.attrs);
    objects.addPoint(V(t.pt[0], t.pt[1], t.pt[2]), a);
    objects.addCircle(new rhino.Circle(V(t.pt[0], t.pt[1], t.pt[2]), t.r), a);
  }
  for (const l of model.lots) objects.add(curve3(l.pts3), attrs(l.isSite ? "Context::Lots::Site lot" : "Context::Lots::Cadastre", l.attrs));
  const m = model.meta;
  objects.add(new rhino.TextDot(m.label.split(",")[0], V(m.site[0], m.site[1], m.siteZ)),
    attrs("Context::Site", { geocoded_as: m.label, ground_rl: r2(m.siteZ) }));

  const strings = T(doc, "strings");
  const setS = (k, v) => (strings.setString ? strings.setString(k, v) : strings.set(k, v));
  setS("ContextBuilder_MGA_Zone", String(m.zone));
  setS("ContextBuilder_BasePoint_E", m.baseE.toFixed(3));
  setS("ContextBuilder_BasePoint_N", m.baseN.toFixed(3));
  setS("ContextBuilder_Z", m.hasTerrain ? "AHD (from NSW 5 m DEM)" : "flat, z=0 is ground");
  setS("ContextBuilder_Site_E", m.siteE.toFixed(3));
  setS("ContextBuilder_Site_N", m.siteN.toFixed(3));
  setS("ContextBuilder_Address", m.label);
  setS("ContextBuilder_Sources", "OpenStreetMap contributors (ODbL); NSW Spatial Services cadastre, elevation and topographic data (CC BY 4.0)");

  const bytes = doc.toByteArray();
  if (doc.destroy) doc.destroy(); else if (doc.delete) doc.delete();
  return { bytes };
}

function toRhinoMesh(rhino, data) {
  if (!data.f.length) return null;
  const mesh = new rhino.Mesh();
  const vs = T(mesh, "vertices"), fs = T(mesh, "faces");
  for (let i = 0; i < data.v.length; i += 3) vs.add(data.v[i], data.v[i + 1], data.v[i + 2]);
  for (const f of data.f) f.length === 4 ? fs.addFace(f[0], f[1], f[2], f[3]) : fs.addFace(f[0], f[1], f[2]);
  T(mesh, "normals").computeNormals();
  mesh.compact();
  return mesh;
}

// ======================================================================= LiDAR
// Simple, accurate massing from a classified LiDAR point cloud:
//  1. footprints come from the building-class points themselves (0.5 m grid),
//  2. split by cadastral lots (terraces become one solid per lot, party walls on the lot line)
//     and by roof-height steps (main house vs lower rear wing),
//  3. outlines simplified and squared up to the lot / building direction,
//  4. roofs fitted as a few planes (flat, skillion, gable, hip, pyramid = "lowest of the planes"),
//  5. each part is a closed solid with only a handful of planar faces.
export const LIDAR_LAYER = "Context::Buildings::LiDAR massing";
LAYERS.splice(LAYERS.findIndex(([p]) => p === "Context::Buildings::Height tagged"), 0, [LIDAR_LAYER, [150, 150, 160]]);

export function applyLidar(model, cloud, libs, log = () => {}) {
  const { baseE, baseN } = model.meta;
  const n = cloud.n;
  if (!n) return { measured: 0 };
  let hasBld = false;
  for (let i = 0; i < n; i += 5) if (cloud.c[i] === 6) { hasBld = true; break; }
  const isBld = hasBld ? (c) => c === 6 : (c) => c !== 2 && c !== 3 && c !== 4 && c !== 5 && c !== 7 && c !== 9 && c !== 17 && c !== 18;
  const X = new Float64Array(n), Y = new Float64Array(n);
  for (let i = 0; i < n; i++) { X[i] = cloud.x[i] - baseE; Y[i] = cloud.y[i] - baseN; }

  // --- alignment to known footprints (only needed for older GDA94 tiles)
  const [dx, dy] = alignToFootprints(model, X, Y, cloud, isBld, log);
  if (dx || dy) for (let i = 0; i < n; i++) { X[i] += dx; Y[i] += dy; }

  // --- grids
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (let i = 0; i < n; i++) { if (X[i] < minx) minx = X[i]; if (X[i] > maxx) maxx = X[i]; if (Y[i] < miny) miny = Y[i]; if (Y[i] > maxy) maxy = Y[i]; }
  const density = n / Math.max(1, (maxx - minx) * (maxy - miny));
  const cs = density >= 6 ? 0.5 : 1.0;
  const W = Math.ceil((maxx - minx) / cs) + 1, H = Math.ceil((maxy - miny) / cs) + 1;
  const dsm = new Float32Array(W * H).fill(-Infinity);
  const gcs = 2, GW = Math.ceil((maxx - minx) / gcs) + 1, GH = Math.ceil((maxy - miny) / gcs) + 1;
  const gsum = new Float64Array(GW * GH), gcnt = new Uint32Array(GW * GH);
  for (let i = 0; i < n; i++) {
    const c = cloud.c[i];
    if (c === 2) { const k = Math.floor((Y[i] - miny) / gcs) * GW + Math.floor((X[i] - minx) / gcs); gsum[k] += cloud.z[i]; gcnt[k]++; }
    else if (isBld(c)) { const k = Math.floor((Y[i] - miny) / cs) * W + Math.floor((X[i] - minx) / cs); if (cloud.z[i] > dsm[k]) dsm[k] = cloud.z[i]; }
  }
  const gnd = new Float32Array(GW * GH).fill(NaN);
  for (let k = 0; k < GW * GH; k++) if (gcnt[k]) gnd[k] = gsum[k] / gcnt[k];
  fillGaps(gnd, GW, GH, 200);
  const groundAt = (x, y) => {
    let fx = (x - minx) / gcs - 0.5, fy = (y - miny) / gcs - 0.5;
    fx = Math.min(Math.max(fx, 0), GW - 1.001); fy = Math.min(Math.max(fy, 0), GH - 1.001);
    const i = Math.floor(fx), j = Math.floor(fy), u = fx - i, w = fy - j, g = (a, b) => gnd[b * GW + a];
    return (1 - u) * (1 - w) * g(i, j) + u * (1 - w) * g(i + 1, j) + (1 - u) * w * g(i, j + 1) + u * w * g(i + 1, j + 1);
  };
  const cx = (i) => minx + (i + 0.5) * cs, cy = (j) => miny + (j + 0.5) * cs;

  // --- building mask: building points at least 2.2 m above ground, gaps closed, specks removed
  let mask = new Uint8Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const k = j * W + i;
    if (dsm[k] > -Infinity && dsm[k] - groundAt(cx(i), cy(j)) > 2.2) mask[k] = 1;
  }
  mask = erode(dilate(mask, W, H), W, H);                       // close pinholes
  // fill dsm in closed-in cells from neighbours
  for (let pass = 0; pass < 3; pass++) for (let j = 1; j < H - 1; j++) for (let i = 1; i < W - 1; i++) {
    const k = j * W + i; if (!mask[k] || dsm[k] > -Infinity) continue;
    let s = 0, c = 0;
    for (const o of [-1, 1, -W, W]) if (dsm[k + o] > -Infinity) { s += dsm[k + o]; c++; }
    if (c) dsm[k] = s / c;
  }
  smoothDsm(dsm, mask, W, H);

  // --- lots raster (id = index + 1)
  const lotId = new Int32Array(W * H);
  model.lots.forEach((l, idx) => rasterizeId(l.ring, minx, miny, cs, W, H, lotId, idx + 1));

  // --- parts: house-sized lots are modelled in the lot's own frame (front-to-back bands);
  //     everything else (big lots, land outside lots) uses squared-up outlines of the LiDAR mask
  const used = new Uint8Array(W * H);
  const partsOut = [];   // {ring, cells, lot}
  const lotCells = new Map();
  for (let k = 0; k < W * H; k++) if (mask[k] && lotId[k]) { let a = lotCells.get(lotId[k]); if (!a) lotCells.set(lotId[k], (a = [])); a.push(k); }
  for (const [lid, cells] of lotCells) {
    const lot = model.lots[lid - 1], lotArea = Math.abs(signedArea(lot.ring));
    if (lotArea > 1500 || cells.length * cs * cs < 10) continue;
    for (const pr of lotBands(lot.ring, cells, W, cx, cy, dsm, cs, libs)) { partsOut.push({ ...pr, lot }); }
    for (const k of cells) used[k] = 1;
  }
  // remaining building cells: connected components (split by height steps) -> squared-up outlines
  const STEP = 1.2, label = new Int32Array(W * H).fill(-1), comps = [];
  for (let k0 = 0; k0 < W * H; k0++) {
    if (!mask[k0] || used[k0] || label[k0] >= 0) continue;
    const id = comps.length, cells = [k0]; label[k0] = id;
    for (let q = 0; q < cells.length; q++) {
      const k = cells[q], i = k % W, j = (k - i) / W;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ii = i + di, jj = j + dj; if (ii < 0 || jj < 0 || ii >= W || jj >= H) continue;
        const kk = jj * W + ii;
        if (mask[kk] && !used[kk] && label[kk] < 0 && lotId[kk] === lotId[k] && Math.abs(dsm[kk] - dsm[k]) < STEP) { label[kk] = id; cells.push(kk); }
      }
    }
    comps.push({ cells, lot: lotId[k0] });
  }
  const minCells = Math.ceil(12 / (cs * cs));
  for (const p of comps) {
    if (p.cells.length < minCells) continue;
    const set = new Set(p.cells);
    let ring = traceOutline(p.cells, set, W, minx, miny, cs);
    if (!ring) continue;
    ring = simplifyRing(ring, cs * 1.2) || ring;
    const lot = p.lot ? model.lots[p.lot - 1] : null;
    const theta = dominantAngle(ring);
    const rect = orientedRect(ring, theta);
    const rectangular = Math.abs(signedArea(ring)) / Math.abs(signedArea(rect)) > 0.82;
    ring = rectangular ? rect : (regularize(ring, theta) || ring);
    if (lot) {
      try {
        let bestPoly = null, ba = 0;
        for (const poly of libs.intersection([ring], [lot.ring])) { const a = Math.abs(signedArea(poly[0])); if (a > ba) { ba = a; bestPoly = poly[0]; } }
        if (bestPoly) ring = cleanRing(bestPoly) || ring;
      } catch (e) { /* keep */ }
    }
    partsOut.push({ ring, cells: p.cells, lot });
  }

  // --- roofs and solids
  const out = [];
  for (const p of partsOut) {
    let ring = cleanRing(p.ring);
    if (!ring || Math.abs(signedArea(ring)) < 6) continue;
    ring = simplifyRing(ring, 0.15) || ring;
    const samp = [];
    for (const k of p.cells) {
      const i = k % W, j = (k - i) / W, x = cx(i), y = cy(j);
      if (pointInRing([x, y], ring)) samp.push([x, y, dsm[k]]);
    }
    if (samp.length < 8) continue;
    const zs = samp.map((q) => q[2]);
    const c0 = centroid(ring);
    let ground = groundAt(c0[0], c0[1]);
    for (const q of ring) ground = Math.min(ground, groundAt(q[0], q[1]));
    const top = quantile(zs, 0.95);
    if (top - ground < 2.2) continue;
    const roof = fitPlanes(samp, ground);
    const areaP = Math.abs(signedArea(ring));
    // tree crowns classified as building: small, irregular and much taller than a house
    if (roof.rms > 0.9 && areaP < 80 && top - ground > 11) continue;
    const z0 = ground - SETTINGS.BUILDING_EMBED_M;
    let mesh = null, z1 = top, form = roof.form;
    const flat = roof.planes.length === 1 && roof.planes[0][1] === 0 && roof.planes[0][2] === 0;
    if (flat) z1 = roof.planes[0][0];
    else {
      try { mesh = planesSolid(ring, roof.planes, z0, ground + 2.4, libs); } catch (e) { mesh = null; }
      if (!mesh) { form = "flat (averaged)"; z1 = quantile(zs, 0.6); }
    }
    out.push({
      ring, z0, z1, ground, mesh, source: "LiDAR", lidar: true, roofForm: form, layer: LIDAR_LAYER,
      attrs: { source: "LiDAR (NSW Spatial Services)", lot: p.lot ? p.lot.attrs.lot : undefined, roof_form: form,
        height_m: r2(top - ground), ground_rl: r2(ground), top_rl: r2(top), eave_rl: r2(quantile(zs, 0.1)),
        roof_fit_rms_m: r2(roof.rms) },
    });
  }

  // --- drop small parts far taller than their neighbourhood (tree crowns, masts)
  const cent = out.map((b) => centroid(b.ring));
  const keepOut = out.filter((b, i) => {
    const a = Math.abs(signedArea(b.ring)); if (a >= 60) return true;
    const h = b.z1 - b.ground, hs = [];
    for (let j = 0; j < out.length; j++) if (j !== i && Math.hypot(cent[j][0] - cent[i][0], cent[j][1] - cent[i][1]) < 35) hs.push(out[j].z1 - out[j].ground);
    if (hs.length < 4) return true;
    return h < Math.max(1.7 * quantile(hs, 0.5), quantile(hs, 0.9) + 2);
  });
  out.length = 0; out.push(...keepOut);

  // --- replace estimated / outline buildings inside the LiDAR coverage with the measured parts
  const inCover = (p) => p[0] > minx + 2 && p[0] < maxx - 2 && p[1] > miny + 2 && p[1] < maxy - 2;
  const kept = model.buildings.filter((b) => !inCover(centroid(b.ring)));
  // carry names / addresses from the old outlines onto the parts they contain
  for (const b of out) {
    const c = centroid(b.ring);
    const old = model.buildings.find((o) => o.attrs && (o.attrs.name || o.attrs.address) && pointInRing(c, o.ring));
    if (old) { b.attrs.name = old.attrs.name; b.attrs.address = old.attrs.address; }
  }
  model.buildings = kept.concat(out);
  model.stats.Lidar = out.length;
  log(`LiDAR massing: ${out.length} building parts from ${(n / 1e6).toFixed(2)} M points (${cs} m grid)`);
  return { measured: out.length, shift: [dx, dy], classified: hasBld };
}

// ------------------------------------------------------------- LiDAR helpers
function alignToFootprints(model, X, Y, cloud, isBld, log) {
  const known = model.buildings.filter((b) => b.source !== "Lot" && b.source !== "LiDAR" && !b.hasParts);
  if (known.length < 5) return [0, 0];
  const cell = 0.5;
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (const b of known) for (const p of b.ring) { minx = Math.min(minx, p[0]); miny = Math.min(miny, p[1]); maxx = Math.max(maxx, p[0]); maxy = Math.max(maxy, p[1]); }
  const W = Math.ceil((maxx - minx) / cell) + 1, H = Math.ceil((maxy - miny) / cell) + 1;
  if (W * H > 2.5e7) return [0, 0];
  const mask = new Int32Array(W * H);
  for (const b of known) rasterizeId(b.ring, minx, miny, cell, W, H, mask, 1);
  const n = X.length, sample = [], step = Math.max(1, Math.floor(n / 300000));
  for (let i = 0; i < n; i += step) if (isBld(cloud.c[i])) sample.push(i);
  const score = (sx, sy) => {
    let s = 0;
    for (const i of sample) {
      const gx = Math.floor((X[i] + sx - minx) / cell), gy = Math.floor((Y[i] + sy - miny) / cell);
      if (gx >= 0 && gy >= 0 && gx < W && gy < H && mask[gy * W + gx]) s++;
    }
    return s;
  };
  const s0 = score(0, 0);
  let best = s0, bx = 0, by = 0;
  for (let sx = -2.5; sx <= 2.5001; sx += 0.25) for (let sy = -2.5; sy <= 2.5001; sy += 0.25) {
    const s = score(sx, sy); if (s > best) { best = s; bx = sx; by = sy; }
  }
  if (best < s0 * 1.05) return [0, 0];                           // no clear improvement: leave as is
  log(`LiDAR aligned to footprints: shift ${bx.toFixed(2)} m E, ${by.toFixed(2)} m N`);
  return [bx, by];
}

function fillGaps(G, W, H, maxPasses) {
  for (let pass = 0; pass < maxPasses; pass++) {
    let empty = 0; const C = G.slice();
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const k = j * W + i; if (!Number.isNaN(C[k])) continue;
      let s = 0, c = 0;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ii = i + di, jj = j + dj;
        if (ii >= 0 && jj >= 0 && ii < W && jj < H && !Number.isNaN(C[jj * W + ii])) { s += C[jj * W + ii]; c++; }
      }
      if (c) G[k] = s / c; else empty++;
    }
    if (!empty) break;
  }
  for (let k = 0; k < G.length; k++) if (Number.isNaN(G[k])) G[k] = 0;
}
function dilate(m, W, H) {
  const o = m.slice();
  for (let j = 1; j < H - 1; j++) for (let i = 1; i < W - 1; i++) { const k = j * W + i; if (!m[k] && (m[k - 1] || m[k + 1] || m[k - W] || m[k + W])) o[k] = 1; }
  return o;
}
function erode(m, W, H) {
  const o = m.slice();
  for (let j = 1; j < H - 1; j++) for (let i = 1; i < W - 1; i++) { const k = j * W + i; if (m[k] && (!m[k - 1] || !m[k + 1] || !m[k - W] || !m[k + W])) o[k] = 0; }
  return o;
}
// 3x3 median of building cells only (removes gutter / aerial spikes, keeps steps)
function smoothDsm(dsm, mask, W, H) {
  const src = dsm.slice(), w = [];
  for (let j = 1; j < H - 1; j++) for (let i = 1; i < W - 1; i++) {
    const k = j * W + i; if (!mask[k]) continue;
    w.length = 0;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const kk = k + dj * W + di; if (mask[kk] && src[kk] > -Infinity) w.push(src[kk]); }
    if (w.length >= 3) { w.sort((a, b) => a - b); dsm[k] = w[w.length >> 1]; }
  }
}
function rasterizeId(ring, minx, miny, cell, W, H, grid, id) {
  let y0 = Infinity, y1 = -Infinity;
  for (const p of ring) { y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
  for (let gy = Math.max(0, Math.floor((y0 - miny) / cell)); gy <= Math.min(H - 1, Math.ceil((y1 - miny) / cell)); gy++) {
    const y = miny + (gy + 0.5) * cell, xs = [];
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y)) xs.push(xi + (y - yi) * (xj - xi) / (yj - yi));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2)
      for (let gx = Math.max(0, Math.ceil((xs[k] - minx) / cell - 0.5)); gx <= Math.min(W - 1, Math.floor((xs[k + 1] - minx) / cell - 0.5)); gx++)
        grid[gy * W + gx] = id;
  }
}

// Outer boundary of a set of grid cells, as a CCW ring in model coordinates.
function traceOutline(cells, set, W, minx, miny, cs) {
  const edges = new Map();                    // start corner key -> list of end corner keys
  const key = (i, j) => i * 1000003 + j;
  const add = (a, b) => { let l = edges.get(a); if (!l) edges.set(a, (l = [])); l.push(b); };
  for (const k of cells) {
    const i = k % W, j = (k - i) / W;
    if (!set.has(k - W)) add(key(i, j), key(i + 1, j));             // bottom
    if (!set.has(k + 1)) add(key(i + 1, j), key(i + 1, j + 1));     // right
    if (!set.has(k + W)) add(key(i + 1, j + 1), key(i, j + 1));     // top
    if (!set.has(k - 1)) add(key(i, j + 1), key(i, j));             // left
  }
  const dec = (kk) => { const j = kk % 1000003, i = (kk - j) / 1000003; return [i, j]; };
  let best = null, bestA = 0;
  while (edges.size) {
    const [start] = edges.keys();
    const loop = [start];
    let cur = start, prev = null, guard = 0;
    while (guard++ < 1e6) {
      const l = edges.get(cur); if (!l || !l.length) break;
      let pick = 0;
      if (l.length > 1 && prev !== null) {                          // at a pinch point prefer the left turn
        const [pi, pj] = dec(prev), [ci, cj] = dec(cur);
        const din = [ci - pi, cj - pj];
        let bestTurn = -Infinity;
        l.forEach((nx, idx) => { const [ni, nj] = dec(nx); const d = [ni - ci, nj - cj]; const cr = din[0] * d[1] - din[1] * d[0]; if (cr > bestTurn) { bestTurn = cr; pick = idx; } });
      }
      const nxt = l.splice(pick, 1)[0];
      if (!l.length) edges.delete(cur);
      prev = cur; cur = nxt;
      if (cur === start) break;
      loop.push(cur);
    }
    const pts = loop.map((kk) => { const [i, j] = dec(kk); return [minx + i * cs, miny + j * cs]; });
    if (pts.length >= 4) {
      const r = pts.concat([pts[0]]); const a = signedArea(r);
      if (a > bestA) { bestA = a; best = r; }
    }
  }
  return best;
}

// Minimum bounding rectangle of a ring in a given direction (CCW closed ring).
function orientedRect(ring, theta) {
  const ax = Math.cos(theta), ay = Math.sin(theta);
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const [x, y] of ring) { const u = x * ax + y * ay, v = -x * ay + y * ax; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
  const P = (u, v) => [u * ax - v * ay, u * ay + v * ax];
  return [P(u0, v0), P(u1, v0), P(u1, v1), P(u0, v1), P(u0, v0)];
}

// House-sized lot: read the building front-to-back in the lot's own frame and return band-shaped parts.
function lotBands(lotRing, cells, W, cx, cy, dsm, cs, libs) {
  const th0 = dominantAngle(lotRing);
  // depth axis = the lot's longer dimension
  const ext = (t) => { const ax = Math.cos(t), ay = Math.sin(t); let a = Infinity, b = -Infinity; for (const [x, y] of lotRing) { const u = x * ax + y * ay; a = Math.min(a, u); b = Math.max(b, u); } return b - a; };
  const theta = ext(th0) >= ext(th0 + Math.PI / 2) ? th0 : th0 + Math.PI / 2;
  const ax = Math.cos(theta), ay = Math.sin(theta);
  const U = (x, y) => x * ax + y * ay, V = (x, y) => -x * ay + y * ax;
  const P = (u, v) => [u * ax - v * ay, u * ay + v * ax];
  let lv0 = Infinity, lv1 = -Infinity, lu0 = Infinity, lu1 = -Infinity;
  for (const [x, y] of lotRing) { const u = U(x, y), v = V(x, y); lu0 = Math.min(lu0, u); lu1 = Math.max(lu1, u); lv0 = Math.min(lv0, v); lv1 = Math.max(lv1, v); }
  const lotW = lv1 - lv0;
  // depth bins (0.5 m)
  const bw = 0.5, nb = Math.ceil((lu1 - lu0) / bw) + 1;
  const bins = Array.from({ length: nb }, () => ({ v: [], z: [] }));
  for (const k of cells) {
    const i = k % W, j = (k - i) / W, x = cx(i), y = cy(j);
    const b = Math.floor((U(x, y) - lu0) / bw); if (b < 0 || b >= nb) continue;
    bins[b].v.push(V(x, y)); bins[b].z.push(dsm[k]);
  }
  const occ = bins.map((b) => b.v.length * cs * cs / bw);            // occupied width (m) per bin
  const hz = bins.map((b) => (b.z.length ? quantile(b.z, 0.5) : NaN));
  // runs of occupied bins (at least 1.2 m of building across), gaps <= 1 m bridged
  const runs = [];
  let cur = null, gap = 0;
  for (let b = 0; b < nb; b++) {
    if (occ[b] >= Math.min(1.2, lotW * 0.3)) {
      if (cur && (gap * bw > 1 || Math.abs(hz[b] - cur.lastZ) > 1.2)) { runs.push(cur); cur = null; }
      if (!cur) cur = { b0: b, b1: b, lastZ: hz[b], zs: [] };
      cur.b1 = b; cur.lastZ = 0.6 * cur.lastZ + 0.4 * hz[b]; cur.zs.push(hz[b]); gap = 0;
    } else if (cur) { gap++; if (gap * bw > 1) { runs.push(cur); cur = null; } }
  }
  if (cur) runs.push(cur);
  // merge runs shorter than 2 m into a neighbour
  for (let pass = 0; pass < 3; pass++) for (let r = 0; r < runs.length; r++) {
    const R = runs[r]; if ((R.b1 - R.b0 + 1) * bw >= 2 || runs.length === 1) continue;
    const nbIdx = r > 0 ? r - 1 : r + 1; const N = runs[nbIdx];
    N.b0 = Math.min(N.b0, R.b0); N.b1 = Math.max(N.b1, R.b1); runs.splice(r, 1); r--;
  }
  const parts = [];
  for (const R of runs) {
    const u0 = lu0 + R.b0 * bw, u1 = lu0 + (R.b1 + 1) * bw;
    const vs = [], partCells = [];
    for (const k of cells) {
      const i = k % W, j = (k - i) / W, x = cx(i), y = cy(j), u = U(x, y);
      if (u >= u0 && u <= u1) { vs.push(V(x, y)); partCells.push(k); }
    }
    if (vs.length < 8) continue;
    let v0 = quantile(vs, 0.03) - cs / 2, v1 = quantile(vs, 0.97) + cs / 2;
    // fills (nearly) the lot width: run to the lot lines (party walls)
    if (v0 - lv0 < 0.9) v0 = lv0 - 5;
    if (lv1 - v1 < 0.9) v1 = lv1 + 5;
    const rect = [P(u0, v0), P(u1, v0), P(u1, v1), P(u0, v1), P(u0, v0)];
    try {
      let best = null, ba = 0;
      for (const poly of libs.intersection([rect], [lotRing])) { const a = Math.abs(signedArea(poly[0])); if (a > ba) { ba = a; best = poly[0]; } }
      if (best && ba >= 6) parts.push({ ring: best, cells: partCells });
    } catch (e) { /* skip */ }
  }
  return parts;
}

function dominantAngle(ring) {
  const bins = new Float64Array(90);
  for (let i = 0; i < ring.length - 1; i++) {
    const dx = ring[i + 1][0] - ring[i][0], dy = ring[i + 1][1] - ring[i][1], L = Math.hypot(dx, dy);
    let a = Math.round((Math.atan2(dy, dx) * 180 / Math.PI) % 90); if (a < 0) a += 90; bins[a % 90] += L;
  }
  let best = 0, bv = -1;
  for (let a = 0; a < 90; a++) { let v = 0; for (let d = -3; d <= 3; d++) v += bins[(a + d + 90) % 90]; if (v > bv) { bv = v; best = a; } }
  return best * Math.PI / 180;
}

// Square up a simplified outline: edges within 15° of the dominant directions are snapped to them,
// nearly collinear neighbours merged, corners recomputed as line intersections.
function regularize(ring, theta) {
  const pts = ring.slice(0, -1); const n = pts.length; if (n < 3) return null;
  let lines = [];
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    let dx = b[0] - a[0], dy = b[1] - a[1]; const L = Math.hypot(dx, dy); if (L < 1e-6) continue;
    dx /= L; dy /= L;
    let ang = Math.atan2(dy, dx) - theta;
    const q = Math.round(ang / (Math.PI / 2));
    if (Math.abs(ang - q * Math.PI / 2) < 15 * Math.PI / 180) { const t = theta + q * Math.PI / 2; dx = Math.cos(t); dy = Math.sin(t); }
    lines.push({ p: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], d: [dx, dy], L });
  }
  // merge consecutive near-parallel, near-collinear lines
  for (let pass = 0; pass < 3; pass++) {
    const m = [];
    for (const ln of lines) {
      const last = m[m.length - 1];
      if (last && Math.abs(last.d[0] * ln.d[1] - last.d[1] * ln.d[0]) < 0.05 && last.d[0] * ln.d[0] + last.d[1] * ln.d[1] > 0 &&
          Math.abs((ln.p[0] - last.p[0]) * last.d[1] - (ln.p[1] - last.p[1]) * last.d[0]) < 0.4) {
        const w = last.L + ln.L;
        last.p = [(last.p[0] * last.L + ln.p[0] * ln.L) / w, (last.p[1] * last.L + ln.p[1] * ln.L) / w]; last.L = w;
      } else m.push({ ...ln });
    }
    if (m.length > 2) { const f = m[0], l = m[m.length - 1];
      if (Math.abs(f.d[0] * l.d[1] - f.d[1] * l.d[0]) < 0.05 && f.d[0] * l.d[0] + f.d[1] * l.d[1] > 0 &&
          Math.abs((f.p[0] - l.p[0]) * l.d[1] - (f.p[1] - l.p[1]) * l.d[0]) < 0.4) {
        const w = l.L + f.L; f.p = [(f.p[0] * f.L + l.p[0] * l.L) / w, (f.p[1] * f.L + l.p[1] * l.L) / w]; f.L = w; m.pop();
      } }
    lines = m;
  }
  if (lines.length < 3) return null;
  const outPts = [];
  for (let i = 0; i < lines.length; i++) {
    const A = lines[(i - 1 + lines.length) % lines.length], B = lines[i];
    const den = A.d[0] * B.d[1] - A.d[1] * B.d[0];
    if (Math.abs(den) < 1e-3) { outPts.push([(A.p[0] + B.p[0]) / 2, (A.p[1] + B.p[1]) / 2]); continue; }
    const t = ((B.p[0] - A.p[0]) * B.d[1] - (B.p[1] - A.p[1]) * B.d[0]) / den;
    outPts.push([A.p[0] + A.d[0] * t, A.p[1] + A.d[1] * t]);
  }
  const r = cleanRing(outPts);
  if (!r) return null;
  const a0 = Math.abs(signedArea(ring)), a1 = Math.abs(signedArea(r));
  if (a1 < a0 * 0.75 || a1 > a0 * 1.3) return null;             // regularising went wrong: keep simplified
  // reject self-intersecting results
  for (let i = 0; i < r.length - 1; i++) for (let j = i + 2; j < r.length - 1; j++) {
    if (i === 0 && j === r.length - 2) continue;
    if (segX(r[i], r[i + 1], r[j], r[j + 1])) return null;
  }
  return r;
}
function segX(a, b, c, d) {
  const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b) && o(a, b, c) !== 0 && o(c, d, a) !== 0;
}

// Roof as the lowest of up to 4 planes (flat, skillion, gable, hip, pyramid). planes: [a, b, c] for z = a + b x + c y
// (x, y relative to the sample centroid are folded back into absolute coordinates on return).
function fitPlanes(samp0, ground) {
  // ignore small, much taller elements (spires, aerials, tree crowns leaking into the building class)
  let samp = samp0;
  const med0 = quantile(samp0.map((p) => p[2]), 0.5);
  const high = samp0.filter((p) => p[2] > med0 + 3);
  if (high.length && high.length < 0.25 * samp0.length) samp = samp0.filter((p) => p[2] <= med0 + 3);
  const m = samp.length;
  const mx = samp.reduce((s, p) => s + p[0], 0) / m, my = samp.reduce((s, p) => s + p[1], 0) / m;
  const P = samp.map(([x, y, z]) => [x - mx, y - my, z]);
  const trimmed = (f) => { const a = P.map(([x, y, z]) => Math.abs(z - f(x, y))).sort((p, q) => p - q); const k = Math.max(1, Math.floor(a.length * 0.85)); let s = 0; for (let i = 0; i < k; i++) s += a[i] * a[i]; return Math.sqrt(s / k); };
  const evalMin = (planes) => (x, y) => { let z = Infinity; for (const [a, b, c] of planes) z = Math.min(z, a + b * x + c * y); return z; };
  const zMed = quantile(P.map((p) => p[2]), 0.5);
  const cands = [{ planes: [[zMed, 0, 0]], rms: trimmed(() => zMed), form: "flat" }];
  // RANSAC: up to 4 planes
  let rest = P.map((_, i) => i), found = [];
  let seed = 12345; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let iter = 0; iter < 4 && rest.length >= 12; iter++) {
    let best = null, bestIn = 0;
    for (let t = 0; t < 120; t++) {
      const a = P[rest[Math.floor(rnd() * rest.length)]], b = P[rest[Math.floor(rnd() * rest.length)]], c = P[rest[Math.floor(rnd() * rest.length)]];
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      if (Math.abs(nz) < 1e-6) continue;
      const B = -nx / nz, C = -ny / nz; if (Math.hypot(B, C) > 1.6) continue;   // steeper than ~58°: not a roof
      const A = a[2] - B * a[0] - C * a[1];
      let inl = 0; for (const i of rest) if (Math.abs(P[i][2] - (A + B * P[i][0] + C * P[i][1])) < 0.2) inl++;
      if (inl > bestIn) { bestIn = inl; best = [A, B, C]; }
    }
    if (!best || bestIn < Math.max(8, 0.08 * P.length)) break;
    const ins = rest.filter((i) => Math.abs(P[i][2] - (best[0] + best[1] * P[i][0] + best[2] * P[i][1])) < 0.25);
    const ref = lsq(ins.map((i) => [1, P[i][0], P[i][1]]), ins.map((i) => P[i][2])) || best;
    if (Math.hypot(ref[1], ref[2]) < 0.05) { ref[1] = 0; ref[2] = 0; ref[0] = quantile(ins.map((i) => P[i][2]), 0.5); }
    found.push(ref);
    const insSet = new Set(ins); rest = rest.filter((i) => !insSet.has(i));
    const f = evalMin(found);
    cands.push({ planes: found.slice(), rms: trimmed(f), form: ["skillion", "gable", "hip / multi-pitch", "hip / multi-pitch"][found.length - 1] });
  }
  for (const c of cands) c.score = c.rms + 0.04 * (c.planes.length - 1);
  cands.sort((a, b) => a.score - b.score);
  let win = cands[0];
  if (win.planes.length === 1 && win.planes[0][1] === 0 && win.planes[0][2] === 0) win.form = "flat";
  if (win.rms > 0.6) win = { planes: [[quantile(P.map((p) => p[2]), 0.5), 0, 0]], rms: win.rms, form: "flat (averaged)" };
  // back to absolute x, y
  const planes = win.planes.map(([a, b, c]) => [a - b * mx - c * my, b, c]);
  if (planes.length === 1 && planes[0][1] === 0 && planes[0][2] === 0) planes[0][0] = Math.max(planes[0][0], ground + 2.4);
  return { planes, rms: win.rms, form: win.form };
}

// Closed solid of a footprint under a roof that is the lowest of several planes.
// Roof faces are the exact regions where each plane is lowest; walls are planar quads split where the active plane changes.
function planesSolid(ring, planes, z0, zMinRoof, libs) {
  const f = (pl, x, y) => pl[0] + pl[1] * x + pl[2] * y;
  const roofZ = (x, y) => { let z = Infinity; for (const pl of planes) z = Math.min(z, f(pl, x, y)); return Math.max(z, zMinRoof); };
  if (Math.min(...ring.map((p) => roofZ(p[0], p[1]))) <= zMinRoof + 1e-6 && planes.length > 1) {
    // eaves would hit the minimum: clamp handled by the planes themselves is not exact; fall back
  }
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (const p of ring) { minx = Math.min(minx, p[0]); miny = Math.min(miny, p[1]); maxx = Math.max(maxx, p[0]); maxy = Math.max(maxy, p[1]); }
  const pad = 50, box = [[minx - pad, miny - pad], [maxx + pad, miny - pad], [maxx + pad, maxy + pad], [minx - pad, maxy + pad]];
  // half-plane {pl_i <= pl_j}  ->  (a_i - a_j) + (b_i - b_j) x + (c_i - c_j) y <= 0, clipped from the big box
  const half = (pi, pj) => {
    const A = pi[0] - pj[0], B = pi[1] - pj[1], C = pi[2] - pj[2];
    const val = (p) => A + B * p[0] + C * p[1];
    const outp = [];
    for (let i = 0; i < box.length; i++) {
      const p = box[i], q = box[(i + 1) % box.length], vp = val(p), vq = val(q);
      if (vp <= 0) outp.push(p);
      if ((vp <= 0) !== (vq <= 0)) { const t = vp / (vp - vq); outp.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
    }
    return outp.length >= 3 ? [outp.concat([outp[0]])] : null;
  };
  const regions = [];
  for (let i = 0; i < planes.length; i++) {
    let reg = [[ring]];
    for (let j = 0; j < planes.length && reg.length; j++) {
      if (j === i) continue;
      const h = half(planes[i], planes[j]);
      if (!h) { reg = []; break; }
      reg = libs.intersection(reg, h);
    }
    for (const poly of reg) if (Math.abs(signedArea(poly[0])) > 0.05) regions.push({ i, rings: poly });
  }
  if (!regions.length) return null;
  // walls: split each footprint edge where the lowest plane changes
  const wallPts = [];
  const nR = ring.length - 1;
  for (let e = 0; e < nR; e++) {
    const a = ring[e], b = ring[e + 1];
    wallPts.push(a);
    const lin = planes.map((pl) => [f(pl, a[0], a[1]), f(pl, b[0], b[1]) - f(pl, a[0], a[1])]); // value(t) = v0 + t*dv
    let t = 0, cur = 0, curV = Infinity;
    lin.forEach(([v0], k) => { if (v0 < curV) { curV = v0; cur = k; } });
    for (let guard = 0; guard < planes.length; guard++) {
      let nt = Infinity, nk = -1;
      lin.forEach(([v0, dv], k) => {
        if (k === cur) return;
        const [c0, cd] = lin[cur], den = (dv - cd);
        if (den >= -1e-12) return;                                // k must be falling relative to current
        const tt = (c0 - v0) / den;
        if (tt > t + 1e-6 && tt < 1 - 1e-6 && tt < nt) { nt = tt; nk = k; }
      });
      if (nk < 0) break;
      t = nt; cur = nk;
      wallPts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  // assemble with welded vertices
  const v = [], faces = [], idx = new Map();
  const vid = (x, y, z) => {
    const k = `${Math.round(x * 200)},${Math.round(y * 200)},${Math.round(z * 200)}`;
    let id = idx.get(k); if (id === undefined) { id = v.length / 3; v.push(x, y, z); idx.set(k, id); } return id;
  };
  const nW = wallPts.length;
  const bot = wallPts.map((p) => vid(p[0], p[1], z0)), topI = wallPts.map((p) => vid(p[0], p[1], roofZ(p[0], p[1])));
  for (let i = 0; i < nW; i++) { const j = (i + 1) % nW; faces.push([bot[i], bot[j], topI[j], topI[i]]); }
  const fl = libs.earcut(wallPts.flat());
  const floorTris = [];
  for (let k = 0; k < fl.length; k += 3) floorTris.push([bot[fl[k]], bot[fl[k + 2]], bot[fl[k + 1]]]);
  faces.push(...pairTriangles(floorTris, v));
  for (const r of regions) {
    const pl = planes[r.i];
    const flat = [], holes = [], ids = [];
    r.rings.forEach((rr, ri) => {
      if (ri > 0) holes.push(flat.length / 2);
      for (const p of rr.slice(0, -1)) { flat.push(p[0], p[1]); ids.push(vid(p[0], p[1], Math.max(f(pl, p[0], p[1]), zMinRoof))); }
    });
    const t = libs.earcut(flat, holes.length ? holes : null);
    const tris = [];
    for (let k = 0; k < t.length; k += 3) tris.push([ids[t[k]], ids[t[k + 1]], ids[t[k + 2]]]);
    faces.push(...pairTriangles(tris, v));
  }
  return { v, f: faces.filter((fc) => new Set(fc).size === fc.length) };
}

// Coplanar triangles -> convex quads where two share an edge (each quad stays one face in Rhino).
function pairTriangles(tris, v) {
  const used = new Array(tris.length).fill(false), out = [];
  const xy = (i) => [v[3 * i], v[3 * i + 1]];
  const convex = (q) => {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = xy(q[i]), b = xy(q[(i + 1) % 4]), c = xy(q[(i + 2) % 4]);
      const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      if (Math.abs(cr) < 1e-9) return false;
      if (sign && Math.sign(cr) !== sign) return false; sign = Math.sign(cr);
    }
    return true;
  };
  for (let a = 0; a < tris.length; a++) {
    if (used[a]) continue;
    let done = false;
    for (let b = a + 1; b < tris.length && !done; b++) {
      if (used[b]) continue;
      const A = tris[a], B = tris[b];
      for (let e = 0; e < 3 && !done; e++) {
        const p = A[e], q = A[(e + 1) % 3];
        const bi = B.indexOf(q), bj = B.indexOf(p);
        if (bi < 0 || bj < 0 || (bi + 1) % 3 !== bj) continue;      // shared edge, opposite direction
        const r = A[(e + 2) % 3], s = B[(bi + 2) % 3];
        const quad = [p, s, q, r];
        if (convex(quad)) { out.push(quad); used[a] = used[b] = true; done = true; }
      }
    }
    if (!used[a]) { out.push(tris[a]); used[a] = true; }
  }
  return out;
}

// Douglas-Peucker on a closed ring. Returns closed CCW ring.
function simplifyRing(ring, tol) {
  const pts = ring.slice(0, -1);
  if (pts.length <= 4) return ring;
  let far = 1, fd = 0;
  for (let i = 1; i < pts.length; i++) { const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]); if (d > fd) { fd = d; far = i; } }
  const ext = pts.concat([pts[0]]), keep = new Set([0, far]);
  const dp = (a, b) => {
    let dmax = 0, k = -1;
    const [x1, y1] = ext[a], [x2, y2] = ext[b], L = Math.hypot(x2 - x1, y2 - y1) || 1e-9;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((x2 - x1) * (y1 - ext[i][1]) - (x1 - ext[i][0]) * (y2 - y1)) / L;
      if (d > dmax) { dmax = d; k = i; }
    }
    if (dmax > tol) { keep.add(k); dp(a, k); dp(k, b); }
  };
  dp(0, far); dp(far, pts.length);
  const out = [...keep].filter((i) => i < pts.length).sort((a, b) => a - b).map((i) => pts[i]);
  if (out.length < 3) return null;
  return cleanRing(out);
}
function lsq(A, b) {
  const n = A[0].length, M = Array.from({ length: n }, () => new Float64Array(n + 1));
  for (let r = 0; r < A.length; r++) for (let i = 0; i < n; i++) { for (let j = 0; j < n; j++) M[i][j] += A[r][i] * A[r][j]; M[i][n] += A[r][i] * b[r]; }
  for (let i = 0; i < n; i++) {
    let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r;
    [M[i], M[p]] = [M[p], M[i]];
    if (Math.abs(M[i][i]) < 1e-9) return null;
    for (let r = 0; r < n; r++) if (r !== i) { const fct = M[r][i] / M[i][i]; for (let j = i; j <= n; j++) M[r][j] -= fct * M[i][j]; }
  }
  return Array.from({ length: n }, (_, i) => M[i][n] / M[i][i]);
}
function quantile(arr, q) {
  const a = Float64Array.from(arr).sort();
  return a[Math.min(a.length - 1, Math.max(0, Math.floor(q * (a.length - 1))))];
}
