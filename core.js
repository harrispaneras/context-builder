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

  // ---- roads, paths, rail
  const roadPolys = [], roadAxes = [];
  for (const el of elements) {
    const t = el.tags || {};
    if (el.type !== "way" || !el.geometry) continue;
    const isRoad = t.highway && t.area !== "yes", isRail = t.railway && RAIL_TYPES.has(t.railway);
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
      } else if (vk === "bridge") {
        const path = bridgePath(pts, layerN, zAt, bridgeEndZ);
        addMesh("Context::Roads::Bridges", ribbonMesh(path, width), attrs);
        model.centrelines.push({ pts3: path, attrs });
        model.stats.bridges++;
      } else if (kind === "road") {
        model.centrelines.push({ pts3: drape(pts), attrs });
        roadPolys.push(...roadPolygons(pts, width));
        roadAxes.push({ pts, width });
        model.stats.roads++;
      } else {
        model.paths.push({ pts3: drape(pts, 0.1), attrs });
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
        path = bridgePath(pts, layerN, zAt, bridgeEndZ);
        addMesh("Context::Rail::Bridges", ribbonMesh(path, S.TRACK_WIDTH_M * tracks + 1), attrs);
        model.stats.bridges++;
      } else {
        path = drape(pts, 0.15);
        addMesh("Context::Rail::At grade", ribbonMesh(path, S.TRACK_WIDTH_M * tracks), attrs);
      }
      model.railLines.push({ pts3: path, attrs });
    }
  }

  const roadMerged = libs && libs.union ? safeUnion(libs.union, roadPolys, model.warnings) : [];
  for (const poly of roadMerged) for (const r of poly) model.kerbs.push(drape(r, 0.08));

  if (terrain) addMesh("Context::Terrain", terrainMesh(sitePt, opts.radius || 200, zAt), { source: "NSW 5 m DEM (AHD)" });
  if (libs && libs.earcut) {
    for (const poly of roadMerged) addMesh("Context::Roads::Road surface",
      drapedPolygonMesh(libs.earcut, poly, zAt, terrain ? 4 : 1e9, terrain ? 0.06 : 0.02), { note: "approximate road surface" });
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
    const geom = rhino.Extrusion.create(curve3(b.ring.map((p) => [p[0], p[1], b.z0])), b.z1 - b.z0, true);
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
