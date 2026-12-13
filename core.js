// Context Builder core - shared logic for the web app (and testable in Node).
// Projection (GDA2020 MGA), OSM/cadastre parsing, height rules, road outlines,
// and .3dm writing with rhino3dm.

export const SETTINGS = {
  MGA_ZONE: 56,
  OFFSET_ROUND_M: 100,
  STOREY_HEIGHT_M: 3.2,
  FALLBACK_LEVELS: 2,
  TREE_CROWN_DIAMETER_M: 6,
  LANE_WIDTH_M: 3.3,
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
  footway: 2, pedestrian: 4, path: 1.5, cycleway: 2, steps: 1.5,
  bridleway: 2, track: 3,
};

// Layer tree: [path, [r,g,b]]
export const LAYERS = [
  ["Context", [0, 0, 0]],
  ["Context::Site", [220, 40, 40]],
  ["Context::Buildings", [120, 120, 120]],
  ["Context::Buildings::Height tagged", [120, 120, 120]],
  ["Context::Buildings::Height from levels", [160, 160, 160]],
  ["Context::Buildings::Height estimated", [230, 150, 60]],
  ["Context::Buildings::Parts (3D detail)", [140, 140, 150]],
  ["Context::Buildings::Outlines replaced by parts", [200, 200, 200]],
  ["Context::Roads", [90, 90, 90]],
  ["Context::Roads::Centrelines", [180, 180, 180]],
  ["Context::Roads::Kerb lines", [70, 70, 70]],
  ["Context::Roads::Road surface", [110, 110, 110]],
  ["Context::Roads::Footpaths", [150, 130, 100]],
  ["Context::Roads::Rail", [110, 60, 60]],
  ["Context::Trees", [80, 150, 80]],
  ["Context::Lots", [60, 110, 200]],
  ["Context::Lots::Cadastre", [60, 110, 200]],
  ["Context::Lots::Site lot", [220, 40, 40]],
];
export const HIDDEN_LAYERS = new Set(["Context::Buildings::Outlines replaced by parts"]);

// ---------------------------------------------------------------- projection
export function llToMga(lat, lon, zone = SETTINGS.MGA_ZONE) {
  const a = 6378137.0, f = 1 / 298.257222101, k0 = 0.9996;
  const lon0 = (zone * 6 - 183) * Math.PI / 180;
  const n = f / (2 - f);
  const A = a / (1 + n) * (1 + n ** 2 / 4 + n ** 4 / 64);
  const al = [
    n / 2 - 2 * n ** 2 / 3 + 5 * n ** 3 / 16 + 41 * n ** 4 / 180,
    13 * n ** 2 / 48 - 3 * n ** 3 / 5 + 557 * n ** 4 / 1440,
    61 * n ** 3 / 240 - 103 * n ** 4 / 140,
    49561 * n ** 4 / 161280,
  ];
  const e = Math.sqrt(f * (2 - f));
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

// closed ring, CCW, first == last; null if degenerate
export function cleanRing(pts) {
  let r = dedupe(pts);
  if (r.length < 3) return null;
  const a = r[0], b = r[r.length - 1];
  if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 0.01) r.push([a[0], a[1]]);
  else r[r.length - 1] = [a[0], a[1]];
  if (r.length < 4) return null;
  const A = signedArea(r);
  if (Math.abs(A) < 0.5) return null; // < 0.5 m2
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
      const cosHalf = mx * n1[0] + my * n1[1];
      const s = d / Math.max(cosHalf, 0.35);
      out.push([p[0] + mx * s, p[1] + my * s]);
    }
  });
  return out;
}

// Road corridor as a set of quads (one per segment) plus round-ish joints.
// Built per segment so self-overlapping bends never produce invalid polygons.
export function roadPolygons(pts, width) {
  const h = width / 2, polys = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const seg = [pts[i], pts[i + 1]];
    const L = offsetPolyline(seg, h), R = offsetPolyline(seg, -h);
    polys.push([[L[0], L[1], R[1], R[0], L[0]]]);
  }
  // joint caps (octagons) so bends and junctions close up cleanly
  for (let i = 1; i < pts.length - 1; i++) polys.push([octagon(pts[i], h)]);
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

// ---------------------------------------------------------------- processing
// osm: Overpass JSON (out body geom); cad: ArcGIS JSON (outSR 4326) or null
// site: {lat, lon, label}; opts: {mode: "Offset"|"TrueMGA"}
// libs: {union: polygonClipping.union}
export function processData(osm, cad, site, opts, libs) {
  const [siteE, siteN] = llToMga(site.lat, site.lon);
  let baseE = 0, baseN = 0;
  if (opts.mode !== "TrueMGA") {
    baseE = Math.floor(siteE / SETTINGS.OFFSET_ROUND_M) * SETTINGS.OFFSET_ROUND_M;
    baseN = Math.floor(siteN / SETTINGS.OFFSET_ROUND_M) * SETTINGS.OFFSET_ROUND_M;
  }
  const P = (lat, lon) => { const [e, n] = llToMga(lat, lon); return [e - baseE, n - baseN]; };
  const sitePt = P(site.lat, site.lon);
  const elements = (osm && osm.elements) || [];
  const model = {
    meta: { siteE, siteN, baseE, baseN, mode: opts.mode, label: site.label, site: sitePt, zone: SETTINGS.MGA_ZONE },
    buildings: [], centrelines: [], paths: [], rail: [], kerbs: [], roadSurface: [], trees: [], lots: [],
    stats: { Tagged: 0, FromLevels: 0, Estimated: 0, parts: 0, roads: 0, paths: 0, trees: 0, lots: 0 },
    siteLot: null,
  };

  // buildings
  const outlines = [], parts = [];
  for (const el of elements) {
    const t = el.tags || {};
    if (el.type === "way" && el.geometry && (t.building || t["building:part"])) {
      const ring = cleanRing(el.geometry.map(g => P(g.lat, g.lon)));
      if (!ring) continue;
      const rec = { ring, tags: t, id: `way/${el.id}` };
      (t["building:part"] && !t.building ? parts : outlines).push(rec);
    } else if (el.type === "relation" && t.building) {
      for (const ring of joinOuterRings(el.members || [], P)) outlines.push({ ring, tags: t, id: `relation/${el.id}` });
    }
  }
  const partCentres = parts.map(p => centroid(p.ring));
  for (const p of parts) {
    const h = buildingHeights(p.tags);
    model.buildings.push({ ring: p.ring, ...h, layer: "Context::Buildings::Parts (3D detail)", attrs: bAttrs(p, h) });
    model.stats.parts++;
  }
  const layerFor = { Tagged: "Context::Buildings::Height tagged", FromLevels: "Context::Buildings::Height from levels", Estimated: "Context::Buildings::Height estimated" };
  for (const o of outlines) {
    const h = buildingHeights(o.tags);
    const hasParts = partCentres.some(c => pointInRing(c, o.ring));
    model.buildings.push({ ring: o.ring, ...h, hasParts,
      layer: hasParts ? "Context::Buildings::Outlines replaced by parts" : layerFor[h.source], attrs: bAttrs(o, h) });
    if (!hasParts) model.stats[h.source]++;
  }

  // roads
  const roadPolys = [];
  for (const el of elements) {
    const t = el.tags || {};
    if (el.type !== "way" || !el.geometry) continue;
    if (t.highway && t.area !== "yes") {
      const { width, kind } = roadWidth(t);
      if (!kind) continue;
      const pts = dedupe(el.geometry.map(g => P(g.lat, g.lon)));
      if (pts.length < 2) continue;
      const attrs = { osm_id: `way/${el.id}`, highway: t.highway, name: t.name, width_m: round(width) };
      if (kind === "road") {
        model.centrelines.push({ pts, attrs });
        roadPolys.push(...roadPolygons(pts, width));
        model.stats.roads++;
      } else {
        model.paths.push({ pts, attrs });
        model.stats.paths++;
      }
    } else if (t.railway) {
      const pts = dedupe(el.geometry.map(g => P(g.lat, g.lon)));
      if (pts.length > 1) model.rail.push({ pts, attrs: { osm_id: `way/${el.id}`, railway: t.railway } });
    }
  }
  if (roadPolys.length && libs && libs.union) {
    try {
      const merged = libs.union(...roadPolys); // MultiPolygon: [ [outer, hole...], ... ]
      for (const poly of merged) {
        const rings = poly.map(r => r.map(p => [p[0], p[1]]));
        model.roadSurface.push(rings);
        for (const r of rings) model.kerbs.push(r);
      }
    } catch (e) {
      model.warnings = (model.warnings || []).concat("Road merge failed: " + e.message);
    }
  }

  // trees
  for (const el of elements) {
    const t = el.tags || {};
    if (el.type === "node" && t.natural === "tree") {
      const d = parseLength(t.diameter_crown) || SETTINGS.TREE_CROWN_DIAMETER_M;
      model.trees.push({ pt: P(el.lat, el.lon), r: d / 2, h: parseLength(t.height),
        attrs: { osm_id: `node/${el.id}`, species: t.species || t["species:en"], height_m: t.height } });
      model.stats.trees++;
    }
  }

  // cadastre
  if (cad && Array.isArray(cad.features)) {
    for (const f of cad.features) {
      const at = f.attributes || {};
      const label = at.lotidstring || at.planlabel || null;
      for (const r of (f.geometry && f.geometry.rings) || []) {
        const ring = cleanRing(r.map(([x, y]) => P(y, x)));
        if (!ring) continue;
        const isSite = pointInRing(sitePt, ring);
        model.lots.push({ ring, isSite, attrs: { lot: label, cadid: at.cadid, plan: at.planlabel } });
        model.stats.lots++;
        if (isSite) model.siteLot = label;
      }
    }
  }
  return model;
}

function bAttrs(rec, h) {
  const t = rec.tags;
  const addr = [t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" ");
  return { osm_id: rec.id, height_m: round(h.top), base_m: round(h.base), height_source: h.source,
    building: t.building || t["building:part"], levels: t["building:levels"], name: t.name, address: addr || undefined };
}
const round = x => Math.round(x * 100) / 100;

function joinOuterRings(members, P) {
  const segs = members.filter(m => m.role === "outer" && m.geometry).map(m => m.geometry.map(g => P(g.lat, g.lon)));
  const rings = [], tol = 0.05, eq = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < tol;
  while (segs.length) {
    let cur = segs.shift();
    let grew = true;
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
// rhino: initialised rhino3dm module; earcut: earcut function
// rhino3dm 8 exposes tables as methods, 9+ as properties - support both
// rhino3dm 9 takes points as {X,Y,Z}
const V = (x, y, z) => ({ X: x, Y: y, Z: z });
const T = (o, k) => (typeof o[k] === "function" ? o[k]() : o[k]);

export function build3dm(rhino, model, earcut) {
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
  const polyCurve = (pts, z = 0) => {
    const list = new rhino.Point3dList();
    for (const p of pts) list.add(p[0], p[1], z);
    return new rhino.PolylineCurve(list);
  };

  let fallbackMeshes = 0;
  for (const b of model.buildings) {
    const crv = polyCurve(b.ring, b.base);
    let geom = null;
    try { geom = rhino.Extrusion.create(crv, b.top - b.base, true); } catch (e) { geom = null; }
    if (!geom) { geom = prismMesh(rhino, earcut, b.ring, b.base, b.top); fallbackMeshes++; }
    if (geom) objects.add(geom, attrs(b.layer, b.attrs));
  }
  for (const c of model.centrelines) objects.add(polyCurve(c.pts), attrs("Context::Roads::Centrelines", c.attrs));
  for (const c of model.paths) objects.add(polyCurve(c.pts), attrs("Context::Roads::Footpaths", c.attrs));
  for (const c of model.rail) objects.add(polyCurve(c.pts), attrs("Context::Roads::Rail", c.attrs));
  for (const k of model.kerbs) objects.add(polyCurve(k), attrs("Context::Roads::Kerb lines", { note: "approximate kerb line" }));
  for (const rings of model.roadSurface) {
    const m = flatMesh(rhino, earcut, rings, 0);
    if (m) objects.add(m, attrs("Context::Roads::Road surface", { note: "approximate road surface" }));
  }
  for (const t of model.trees) {
    const a = attrs("Context::Trees", t.attrs);
    objects.addPoint(V(t.pt[0], t.pt[1], 0), a);
    objects.addCircle(new rhino.Circle(V(t.pt[0], t.pt[1], 0), t.r), a);
  }
  for (const l of model.lots) {
    objects.add(polyCurve(l.ring), attrs(l.isSite ? "Context::Lots::Site lot" : "Context::Lots::Cadastre", l.attrs));
  }
  const m = model.meta;
  const dot = new rhino.TextDot(m.label.split(",")[0], V(m.site[0], m.site[1], 0));
  objects.add(dot, attrs("Context::Site", { geocoded_as: m.label }));

  const strings = T(doc, "strings");
  const setS = (k, v) => (strings.setString ? strings.setString(k, v) : strings.set(k, v));
  setS("ContextBuilder_MGA_Zone", String(m.zone));
  setS("ContextBuilder_BasePoint_E", m.baseE.toFixed(3));
  setS("ContextBuilder_BasePoint_N", m.baseN.toFixed(3));
  setS("ContextBuilder_Site_E", m.siteE.toFixed(3));
  setS("ContextBuilder_Site_N", m.siteN.toFixed(3));
  setS("ContextBuilder_Address", m.label);
  setS("ContextBuilder_Sources", "OpenStreetMap contributors (ODbL); NSW Spatial Services cadastre (CC BY 4.0)");

  const bytes = doc.toByteArray();
  if (doc.destroy) doc.destroy(); else if (doc.delete) doc.delete();
  return { bytes, fallbackMeshes };
}

function flatMesh(rhino, earcut, rings, z) {
  const flat = [], holes = [];
  rings.forEach((r, i) => {
    const pts = r.slice(0, -1);
    if (i > 0) holes.push(flat.length / 2);
    for (const p of pts) flat.push(p[0], p[1]);
  });
  const tri = earcut(flat, holes.length ? holes : null);
  if (!tri.length) return null;
  const mesh = new rhino.Mesh();
  for (let i = 0; i < flat.length; i += 2) T(mesh, "vertices").add(flat[i], flat[i + 1], z);
  for (let i = 0; i < tri.length; i += 3) T(mesh, "faces").addFace(tri[i], tri[i + 1], tri[i + 2]);
  T(mesh, "normals").computeNormals();
  mesh.compact();
  return mesh;
}

function prismMesh(rhino, earcut, ring, z0, z1) {
  const pts = ring.slice(0, -1), n = pts.length;
  const tri = earcut(pts.flat());
  const mesh = new rhino.Mesh();
  for (const p of pts) T(mesh, "vertices").add(p[0], p[1], z0);
  for (const p of pts) T(mesh, "vertices").add(p[0], p[1], z1);
  for (let i = 0; i < tri.length; i += 3) {
    T(mesh, "faces").addFace(tri[i], tri[i + 2], tri[i + 1]);
    T(mesh, "faces").addFace(n + tri[i], n + tri[i + 1], n + tri[i + 2]);
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    T(mesh, "faces").addFace(i, j, n + j, n + i);
  }
  T(mesh, "normals").computeNormals();
  return mesh;
}
